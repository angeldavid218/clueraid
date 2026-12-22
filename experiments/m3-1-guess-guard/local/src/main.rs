//! M3.1 local checks. Not part of ClueRaid.
//!
//! Loads the vulnerable M3 binary and the patched M3.1 binary into an
//! in-process SVM, puts each in front of a sealed Session, and records what a
//! caller can observe for a matching and a non-matching guess: result, error
//! code, log lines, return data, and compute units.
//!
//! The rollup hides logs and compute units from callers, so this is where
//! those two are measured. It does not stand in for the public TEE runs.
//!
//! usage: cargo run --release -- <output.json>

use litesvm::LiteSVM;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use std::str::FromStr;

const CHALLENGE_ID: u64 = 31;
const SESSION_LEN: usize = 627;
const NO_WINNER: u32 = 6027;
const NESTED_INVOCATION: u32 = 6033;
const WRONG_SYSVAR: u32 = 6034;
const NOT_SOLE: u32 = 6036;
const BUDGET_NOT_ALLOWED: u32 = 6037;
const ALREADY_ATTEMPTED: u32 = 6026;

fn address(text: &str) -> Address {
    Address::from_str(text).unwrap()
}

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}

fn discriminator(name: &str) -> [u8; 8] {
    let mut out = [0u8; 8];
    out.copy_from_slice(&sha(&[name.as_bytes()])[..8]);
    out
}

#[derive(Clone)]
struct Variant {
    name: &'static str,
    program: Address,
    binary: &'static str,
    guarded: bool,
}

struct World {
    svm: LiteSVM,
    variant: Variant,
    session: Address,
    fixture: Address,
    answer: [u8; 32],
    creator: Address,
}

#[derive(Clone, Debug, PartialEq)]
struct Seen {
    ok: bool,
    error: Option<String>,
    custom: Option<u32>,
    failed_instruction: Option<u8>,
    units: u64,
    logs: Vec<String>,
    return_data_len: usize,
    inner_instructions: usize,
}

impl Seen {
    fn json(&self) -> Value {
        json!({
            "ok": self.ok,
            "error": self.error,
            "customCode": self.custom,
            "failedInstruction": self.failed_instruction,
            "unitsConsumed": self.units,
            "logs": self.logs,
            "returnDataLength": self.return_data_len,
            "innerInstructions": self.inner_instructions,
        })
    }
}

fn parse_custom(text: &str) -> (Option<u8>, Option<u32>) {
    // "InstructionError(1, Custom(6027))"
    let index = text
        .split("InstructionError(")
        .nth(1)
        .and_then(|rest| rest.split(',').next())
        .and_then(|value| value.trim().parse::<u8>().ok());
    let custom = text
        .split("Custom(")
        .nth(1)
        .and_then(|rest| rest.split(')').next())
        .and_then(|value| value.trim().parse::<u32>().ok());
    (index, custom)
}

fn seen_from(meta: &litesvm::types::TransactionMetadata, error: Option<String>) -> Seen {
    let (failed_instruction, custom) = match &error {
        Some(text) => parse_custom(text),
        None => (None, None),
    };
    Seen {
        ok: error.is_none(),
        error,
        custom,
        failed_instruction,
        units: meta.compute_units_consumed,
        logs: meta.logs.clone(),
        return_data_len: meta.return_data.data.len(),
        inner_instructions: meta.inner_instructions.iter().map(|group| group.len()).sum(),
    }
}

impl World {
    fn new(variant: &Variant, winner: Option<Address>, attempts: &[Address]) -> World {
        let mut svm = LiteSVM::new();
        svm.add_program_from_file(variant.program, variant.binary)
            .expect("program binary");
        let fixture = address("E4bKvhdGPML9ThT8ypCbhjWVmsPgius57sZYsLyokwem");
        svm.add_program_from_file(fixture, "../fixture/target/deploy/m3_1_fixture.so")
            .expect("fixture binary");

        let creator = Address::new_from_array(sha(&[b"creator"]));
        let answer = sha(&[b"m3.1 local answer"]);
        let (session, bump) = Address::find_program_address(
            &[b"session", &CHALLENGE_ID.to_le_bytes()],
            &variant.program,
        );
        let mut data = vec![0u8; SESSION_LEN];
        data[..8].copy_from_slice(&discriminator("account:Session"));
        data[8..16].copy_from_slice(&CHALLENGE_ID.to_le_bytes());
        data[16..48].copy_from_slice(creator.as_ref());
        data[48] = 0;
        if let Some(winner) = winner {
            data[49..81].copy_from_slice(winner.as_ref());
        }
        data[81..113].copy_from_slice(&answer);
        for (index, key) in attempts.iter().enumerate() {
            data[113 + index * 32..145 + index * 32].copy_from_slice(key.as_ref());
        }
        data[625] = attempts.len() as u8;
        data[626] = bump;
        svm.set_account(
            session,
            Account {
                lamports: svm.minimum_balance_for_rent_exemption(SESSION_LEN),
                data,
                owner: variant.program,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
        // On the rollup the Magic context is owned by the Magic program.
        svm.set_account(
            address("MagicContext1111111111111111111111111111111"),
            Account {
                lamports: svm.minimum_balance_for_rent_exemption(8),
                data: vec![0u8; 8],
                owner: address("Magic11111111111111111111111111111111111111"),
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
        World { svm, variant: variant.clone(), session, fixture, answer, creator }
    }

    fn player(&mut self, label: &str) -> Keypair {
        let keypair = Keypair::new_from_array(sha(&[b"player", label.as_bytes()]));
        self.svm.airdrop(&keypair.pubkey(), 1_000_000_000).unwrap();
        keypair
    }

    fn game_accounts(&self, signer: Address, sysvar: Option<Address>) -> Vec<AccountMeta> {
        let mut metas = vec![
            AccountMeta::new_readonly(signer, true),
            AccountMeta::new(self.session, false),
            AccountMeta::new_readonly(address("MagicContext1111111111111111111111111111111"), false),
            AccountMeta::new_readonly(address("Magic11111111111111111111111111111111111111"), false),
        ];
        if self.variant.guarded {
            metas.push(AccountMeta::new_readonly(
                sysvar.unwrap_or(address("Sysvar1nstructions1111111111111111111111111")),
                false,
            ));
        }
        metas
    }

    fn guess_data(guess: &[u8; 32]) -> Vec<u8> {
        let mut data = discriminator("global:submit_guess").to_vec();
        data.extend_from_slice(guess);
        data
    }

    fn guess(&self, player: Address, guess: &[u8; 32]) -> Instruction {
        Instruction {
            program_id: self.variant.program,
            accounts: self.game_accounts(player, None),
            data: Self::guess_data(guess),
        }
    }

    fn sanitize(&self, payer: Address) -> Instruction {
        Instruction {
            program_id: self.variant.program,
            accounts: self.game_accounts(payer, None),
            data: discriminator("global:sanitize").to_vec(),
        }
    }

    /// The fixture forwards `data` to the program under test as a CPI.
    fn forwarded(&self, signer: Address, mode_and_data: Vec<u8>) -> Instruction {
        let mut accounts = vec![AccountMeta::new_readonly(self.variant.program, false)];
        accounts.extend(self.game_accounts(signer, None));
        Instruction { program_id: self.fixture, accounts, data: mode_and_data }
    }

    fn transaction(&self, payer: &Keypair, signers: &[&Keypair], instructions: &[Instruction]) -> Transaction {
        let mut all: Vec<&Keypair> = vec![payer];
        all.extend_from_slice(signers);
        Transaction::new_signed_with_payer(
            instructions,
            Some(&payer.pubkey()),
            &all,
            self.svm.latest_blockhash(),
        )
    }

    fn simulate(&self, payer: &Keypair, signers: &[&Keypair], instructions: &[Instruction]) -> Seen {
        match self.svm.simulate_transaction(self.transaction(payer, signers, instructions)) {
            Ok(info) => seen_from(&info.meta, None),
            Err(failed) => seen_from(&failed.meta, Some(format!("{:?}", failed.err))),
        }
    }

    fn send(&mut self, payer: &Keypair, signers: &[&Keypair], instructions: &[Instruction]) -> Seen {
        let tx = self.transaction(payer, signers, instructions);
        let seen = match self.svm.send_transaction(tx) {
            Ok(meta) => seen_from(&meta, None),
            Err(failed) => seen_from(&failed.meta, Some(format!("{:?}", failed.err))),
        };
        self.svm.expire_blockhash();
        seen
    }

    fn session_view(&self) -> Value {
        let data = self.svm.get_account(&self.session).unwrap().data;
        let key = |range: std::ops::Range<usize>| Address::new_from_array(data[range].try_into().unwrap());
        let count = data[625] as usize;
        json!({
            "status": data[48],
            "winner": key(49..81).to_string(),
            "answerIsZero": data[81..113].iter().all(|byte| *byte == 0),
            "attemptCount": count,
            "attempts": (0..count).map(|index| key(113 + index * 32..145 + index * 32).to_string()).collect::<Vec<_>>(),
        })
    }
}

fn budget(tag: u8, value: u64, width: usize) -> Instruction {
    let mut data = vec![tag];
    data.extend_from_slice(&value.to_le_bytes()[..width]);
    Instruction {
        program_id: address("ComputeBudget111111111111111111111111111111"),
        accounts: vec![],
        data,
    }
}

fn unit_limit(units: u32) -> Instruction {
    budget(2, units as u64, 4)
}

fn unit_price(micro_lamports: u64) -> Instruction {
    budget(3, micro_lamports, 8)
}

fn heap_frame(bytes: u32) -> Instruction {
    budget(1, bytes as u64, 4)
}

/// Candidates a caller could try: the answer, and misses at every distance from it.
fn candidates(answer: &[u8; 32]) -> Vec<(&'static str, [u8; 32])> {
    let mut first = *answer;
    first[0] ^= 0x01;
    let mut last = *answer;
    last[31] ^= 0x80;
    let mut inverted = *answer;
    for byte in inverted.iter_mut() {
        *byte = !*byte;
    }
    vec![
        ("answer", *answer),
        ("random", sha(&[b"some other value"])),
        ("first byte differs", first),
        ("last byte differs", last),
        ("every byte differs", inverted),
    ]
}

fn same(rows: &[(&'static str, Seen)]) -> bool {
    rows.windows(2).all(|pair| pair[0].1 == pair[1].1)
}

fn table(rows: &[(&'static str, Seen)]) -> Value {
    Value::Array(
        rows.iter()
            .map(|(name, seen)| json!({ "candidate": name, "observed": seen.json() }))
            .collect(),
    )
}

/// Smallest compute-unit limit at which `instructions` still succeed.
fn threshold(world: &World, payer: &Keypair, instructions: &[Instruction]) -> Option<u32> {
    let run = |limit: u32| {
        let mut all = vec![unit_limit(limit)];
        all.extend_from_slice(instructions);
        world.simulate(payer, &[], &all).ok
    };
    if !run(400_000) {
        return None;
    }
    let (mut low, mut high) = (1u32, 400_000u32);
    while low < high {
        let middle = (low + high) / 2;
        if run(middle) {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    Some(low)
}

fn run_variant(variant: &Variant) -> (Value, Vec<String>) {
    let mut out = serde_json::Map::new();
    let mut failures: Vec<String> = Vec::new();
    let mut expect = |condition: bool, what: &str| {
        if !condition {
            failures.push(format!("{}: {}", variant.name, what));
        }
    };
    let guarded = variant.guarded;
    let other_winner = Address::new_from_array(sha(&[b"earlier winner"]));

    // 1. One guess alone, in a session with no winner and in one that has a winner.
    for (label, winner, attempts) in [
        ("single_guess_no_winner", None, vec![]),
        ("single_guess_winner_exists", Some(other_winner), vec![other_winner]),
    ] {
        let mut world = World::new(variant, winner, &attempts);
        let player = world.player("d");
        let answer = world.answer;
        let rows: Vec<(&'static str, Seen)> = candidates(&answer)
            .into_iter()
            .map(|(name, value)| (name, world.simulate(&player, &[], &[world.guess(player.pubkey(), &value)])))
            .collect();
        let identical = same(&rows);
        out.insert(label.into(), json!({
            "question": "Does a simulated single guess look different when it matches?",
            "identicalForEveryCandidate": identical,
            "rows": table(&rows),
        }));
        if guarded {
            expect(identical, &format!("{label}: observations differ between candidates"));
            expect(rows.iter().all(|(_, seen)| seen.ok), &format!("{label}: a lone guess was rejected"));
        }

        // 2. The compute-unit limit as a tripwire.
        let miss = candidates(&answer)[1].1;
        let limit = threshold(&world, &player, &[world.guess(player.pubkey(), &miss)]);
        let mut probes = Vec::new();
        if let Some(limit) = limit {
            for (name, value) in candidates(&answer) {
                let at = |units: u32| {
                    world.simulate(&player, &[], &[unit_limit(units), world.guess(player.pubkey(), &value)]).ok
                };
                probes.push((name, at(limit), at(limit - 1)));
            }
        }
        let uniform = probes.windows(2).all(|pair| pair[0].1 == pair[1].1 && pair[0].2 == pair[1].2);
        out.insert(format!("{label}_unit_limit"), json!({
            "question": "Can a compute-unit limit set just above a miss tell a match from a miss?",
            "smallestLimitAtWhichAMissSucceeds": limit,
            "rows": probes.iter().map(|(name, at, below)| json!({
                "candidate": name, "okAtThatLimit": at, "okOneUnitBelow": below,
            })).collect::<Vec<_>>(),
            "distinguishable": !uniform,
        }));
        if guarded {
            expect(limit.is_some() && uniform, &format!("{label}: unit limit separates candidates"));
        }
    }

    // 3. Compositions, in a sealed session with no winner.
    let mut world = World::new(variant, None, &[]);
    let attacker = world.player("d");
    let second = world.player("e");
    let answer = world.answer;
    let miss = candidates(&answer)[1].1;
    let compositions: Vec<(&str, &str, Box<dyn Fn(&World, &[u8; 32]) -> (Vec<Instruction>, bool)>)> = vec![
        ("A_guess_then_sanitize", "submit_guess(candidate), sanitize", Box::new(|w: &World, x: &[u8; 32]| {
            (vec![w.guess(attacker.pubkey(), x), w.sanitize(attacker.pubkey())], false)
        })),
        ("B_sanitize_then_guess", "sanitize, submit_guess(candidate)", Box::new(|w: &World, x: &[u8; 32]| {
            (vec![w.sanitize(attacker.pubkey()), w.guess(attacker.pubkey(), x)], false)
        })),
        ("C_two_guesses", "submit_guess(miss) by one key, submit_guess(candidate) by another", Box::new(|w: &World, x: &[u8; 32]| {
            (vec![w.guess(attacker.pubkey(), &miss), w.guess(second.pubkey(), x)], true)
        })),
        ("C_two_guesses_then_sanitize", "submit_guess(miss), submit_guess(candidate), sanitize", Box::new(|w: &World, x: &[u8; 32]| {
            (vec![w.guess(attacker.pubkey(), &miss), w.guess(second.pubkey(), x), w.sanitize(attacker.pubkey())], true)
        })),
        ("E_cpi_guess", "another program calls submit_guess(candidate)", Box::new(|w: &World, x: &[u8; 32]| {
            let mut data = vec![0x20];
            data.extend(World::guess_data(x));
            (vec![w.forwarded(attacker.pubkey(), data)], false)
        })),
        ("E_cpi_guess_then_cpi_sanitize", "another program calls submit_guess(candidate) and then sanitize", Box::new(|w: &World, x: &[u8; 32]| {
            let first = World::guess_data(x);
            let mut data = vec![0x21, first.len() as u8];
            data.extend(first);
            data.extend(discriminator("global:sanitize"));
            (vec![w.forwarded(attacker.pubkey(), data)], false)
        })),
        ("E_cpi_guess_then_top_level_sanitize", "another program calls submit_guess(candidate); sanitize follows at top level", Box::new(|w: &World, x: &[u8; 32]| {
            let mut data = vec![0x20];
            data.extend(World::guess_data(x));
            (vec![w.forwarded(attacker.pubkey(), data), w.sanitize(attacker.pubkey())], false)
        })),
    ];
    for (key, shape, build) in compositions.iter() {
        let rows: Vec<(&'static str, Seen)> = candidates(&answer)
            .into_iter()
            .map(|(name, value)| {
                let (instructions, two_signers) = build(&world, &value);
                let extra: Vec<&Keypair> = if two_signers { vec![&second] } else { vec![] };
                (name, world.simulate(&attacker, &extra, &instructions))
            })
            .collect();
        let identical = same(&rows);
        let all_rejected = rows.iter().all(|(_, seen)| !seen.ok);
        out.insert((*key).into(), json!({
            "transaction": shape,
            "identicalForEveryCandidate": identical,
            "everyCandidateRejected": all_rejected,
            "rows": table(&rows),
        }));
        if guarded {
            expect(identical && all_rejected, &format!("{key}: not uniformly rejected"));
            let wanted = if key.starts_with("E_") { NESTED_INVOCATION } else { NOT_SOLE };
            expect(rows.iter().all(|(_, seen)| seen.custom == Some(wanted) && seen.failed_instruction == Some(0)),
                &format!("{key}: expected custom {wanted} at instruction 0"));
        }
    }
    if !guarded {
        let oracle = out["A_guess_then_sanitize"]["rows"].as_array().unwrap();
        expect(oracle[0]["observed"]["ok"] == true, "baseline: the answer bundle did not succeed");
        expect(oracle[1]["observed"]["customCode"] == NO_WINNER, "baseline: a miss bundle did not return NoWinner");
    }

    // 4. Compute Budget companions, and a wrong sysvar account.
    let budget_rows = vec![
        ("limit and price, then guess", world.simulate(&attacker, &[], &[unit_limit(200_000), unit_price(1), world.guess(attacker.pubkey(), &miss)])),
        ("guess, then limit", world.simulate(&attacker, &[], &[world.guess(attacker.pubkey(), &miss), unit_limit(200_000)])),
        ("limit, then sanitize", world.simulate(&attacker, &[], &[unit_limit(200_000), world.sanitize(attacker.pubkey())])),
        ("heap frame, then guess", world.simulate(&attacker, &[], &[heap_frame(64 * 1024), world.guess(attacker.pubkey(), &miss)])),
    ];
    out.insert("D_compute_budget".into(), json!({
        "rows": budget_rows.iter().map(|(name, seen)| json!({ "transaction": name, "observed": seen.json() })).collect::<Vec<_>>(),
    }));
    if guarded {
        expect(budget_rows[0].1.ok && budget_rows[1].1.ok, "D: an allowed compute budget companion was rejected");
        expect(budget_rows[2].1.custom == Some(NO_WINNER), "D: sanitize with a unit limit did not reach its own check");
        expect(budget_rows[3].1.custom == Some(BUDGET_NOT_ALLOWED), "D: RequestHeapFrame was not refused");
        let mut forged = world.guess(attacker.pubkey(), &miss);
        forged.accounts[4] = AccountMeta::new_readonly(address("SysvarC1ock11111111111111111111111111111111"), false);
        let seen = world.simulate(&attacker, &[], &[forged]);
        out.insert("wrong_sysvar_account".into(), seen.json());
        expect(seen.custom == Some(WRONG_SYSVAR), "a substituted sysvar account was not refused");
    }

    // 5. What the fixture sees of its own invocation.
    let sysvar = address("Sysvar1nstructions1111111111111111111111111");
    let top = world.simulate(&attacker, &[], &[Instruction {
        program_id: world.fixture,
        accounts: vec![AccountMeta::new_readonly(sysvar, false)],
        data: vec![0x10],
    }]);
    let nested = world.simulate(&attacker, &[], &[Instruction {
        program_id: world.fixture,
        accounts: vec![AccountMeta::new_readonly(sysvar, false), AccountMeta::new_readonly(world.fixture, false)],
        data: vec![0x11],
    }]);
    let decode = |seen: &Seen| {
        seen.custom.map(|code| json!({
            "code": format!("0x{code:08x}"),
            "stackHeight": (code >> 24) & 0xf,
            "instructionCount": (code >> 16) & 0xff,
            "currentIndex": (code >> 8) & 0xff,
            "sysvarAddressOk": code & 4 != 0,
            "sysvarReadable": code & 2 != 0,
            "topLevelInstructionIsThisProgram": code & 1 != 0,
        }))
    };
    out.insert("introspection".into(), json!({ "topLevel": decode(&top), "nested": decode(&nested) }));

    // 6. Ordinary play, landed. Wrong, repeat, right, late right, sanitize.
    let mut world = World::new(variant, None, &[]);
    let a = world.player("a");
    let b = world.player("b");
    let c = world.player("c");
    let creator = world.creator;
    let mut steps = Vec::new();
    let d = world.player("d");
    let mut step = |world: &mut World, label: &str, payer: &Keypair, build: &dyn Fn(&World) -> Vec<Instruction>| {
        let instructions = build(world);
        let seen = world.send(payer, &[], &instructions);
        steps.push(json!({ "step": label, "observed": seen.json(), "sessionAfter": world.session_view() }));
        seen
    };
    let wrong = step(&mut world, "A submits a miss", &a, &|w| vec![w.guess(a.pubkey(), &miss)]);
    let repeat = step(&mut world, "A submits again", &a, &|w| vec![w.guess(a.pubkey(), &answer)]);
    let early = step(&mut world, "sanitize before a winner", &a, &|w| vec![w.sanitize(a.pubkey())]);
    let right = step(&mut world, "B submits the answer with a unit limit and price", &b,
        &|w| vec![unit_limit(200_000), unit_price(1), w.guess(b.pubkey(), &answer)]);
    let late = step(&mut world, "C submits the answer later", &c, &|w| vec![w.guess(c.pubkey(), &answer)]);
    let wipe = step(&mut world, "sanitize sent by B", &b, &|w| vec![w.sanitize(b.pubkey())]);
    let after = step(&mut world, "D guesses after sanitize", &d, &|w| vec![w.guess(d.pubkey(), &miss)]);
    let final_view = world.session_view();
    out.insert("G_ordinary_play".into(), json!({ "steps": steps, "final": final_view }));
    expect(wrong.ok && right.ok && late.ok && wipe.ok, "G: an ordinary step failed");
    expect(repeat.custom == Some(ALREADY_ATTEMPTED), "G: the second guess by A was not refused as AlreadyAttempted");
    expect(early.custom == Some(NO_WINNER), "G: sanitize without a winner was not refused");
    expect(!after.ok, "G: a guess after sanitize was accepted");
    expect(final_view["winner"] == b.pubkey().to_string(), "G: winner is not B");
    expect(final_view["winner"] != creator.to_string(), "G: winner is the creator");
    expect(final_view["status"] == 1 && final_view["answerIsZero"] == true, "G: session is not wiped and settled");
    expect(final_view["attemptCount"] == 3, "G: attempt count is not 3");

    // 7. Many random candidates against one state. Every observation must be the same one.
    let mut probe_world = World::new(variant, None, &[]);
    let prober = probe_world.player("d");
    let mut distinct: Vec<Seen> = Vec::new();
    let mut answer_seen = None;
    for index in 0u32..257 {
        let value = if index == 128 { probe_world.answer } else { sha(&[b"candidate", &index.to_le_bytes()]) };
        let seen = probe_world.simulate(&prober, &[], &[probe_world.guess(prober.pubkey(), &value)]);
        if index == 128 {
            answer_seen = Some(seen.clone());
        }
        if !distinct.contains(&seen) {
            distinct.push(seen);
        }
    }
    out.insert("single_guess_257_candidates".into(), json!({
        "candidates": 257,
        "distinctObservations": distinct.len(),
        "unitsSeen": distinct.iter().map(|seen| seen.units).collect::<Vec<_>>(),
        "answerObservation": answer_seen.map(|seen| seen.json()),
    }));
    if guarded {
        expect(distinct.len() == 1, "257 candidates: more than one distinct observation");
    }

    // 8. Same attempt list, with and without a stored winner.
    let mut unlatched = World::new(variant, None, &[other_winner]);
    let mut latched = World::new(variant, Some(other_winner), &[other_winner]);
    let p1 = unlatched.player("d");
    let p2 = latched.player("d");
    let before = unlatched.simulate(&p1, &[], &[unlatched.guess(p1.pubkey(), &miss)]);
    let after_latch = latched.simulate(&p2, &[], &[latched.guess(p2.pubkey(), &miss)]);
    out.insert("miss_before_and_after_a_winner_exists".into(), json!({
        "note": "One earlier attempt in both sessions. Only the stored winner differs.",
        "noWinner": before.json(),
        "winnerStored": after_latch.json(),
        "identical": before == after_latch,
    }));

    (Value::Object(out), failures)
}

fn main() {
    let output = std::env::args().nth(1).expect("output path");
    let variants = [
        Variant {
            name: "vulnerable_m3",
            program: address("DN5t3zumi2QprbGhH1WWq9jPRGoksZbf7V77EGkPYSSw"),
            binary: "../baseline/m3_sanitize.so",
            guarded: false,
        },
        Variant {
            name: "patched_m3_1",
            program: address("BogwMEUtivfC4n9TBDoAFXngptjix9VpupwzHD7Yg1Pp"),
            binary: "../target/deploy/m3_1_guess_guard.so",
            guarded: true,
        },
    ];
    let mut report = serde_json::Map::new();
    let mut failures = Vec::new();
    for variant in variants.iter() {
        let bytes = std::fs::read(variant.binary).expect("binary");
        let (tests, failed) = run_variant(variant);
        failures.extend(failed);
        report.insert(variant.name.into(), json!({
            "programId": variant.program.to_string(),
            "binary": variant.binary,
            "binarySha256": hex::encode(sha(&[&bytes])),
            "tests": tests,
        }));
    }
    let fixture = std::fs::read("../fixture/target/deploy/m3_1_fixture.so").expect("fixture");
    report.insert("fixtureSha256".into(), json!(hex::encode(sha(&[&fixture]))));
    report.insert("failures".into(), json!(failures));
    report.insert("pass".into(), json!(failures.is_empty()));
    std::fs::write(&output, serde_json::to_string_pretty(&Value::Object(report)).unwrap()).unwrap();
    for failure in &failures {
        eprintln!("FAIL {failure}");
    }
    println!("{}", if failures.is_empty() { "LOCAL PASS" } else { "LOCAL FAIL" });
    if !failures.is_empty() {
        std::process::exit(1);
    }
}
