type Leg = { line: string; from: string; to: string };
type Trial = { results: { id: string; selected?: { legs: Leg[] } | null }[] };
type Answer = { id: string; rows: string[]; legs: Partial<Leg>[];
  // Assess a known restoration split independently of rail-line accuracy.
  split?: "one-rail-move" };

export function scoreTrial(trial: Trial, answers: Answer[]) {
  const totals = { line: { match: 0, mismatch: 0, unknown: 0 },
    from: { match: 0, mismatch: 0, unknown: 0 }, to: { match: 0, mismatch: 0, unknown: 0 } };
  const groups = answers.map((answer) => {
    const rows = answer.rows.map(id => trial.results.find(r=>r.id===id));
    const predicted = rows.flatMap(r => r?.selected?.legs ?? []);
    const results = answer.legs.map((known,index) => {
      const actual = predicted[index];
      const fields = (["line","from","to"] as const).flatMap(key => {
        if (known[key] === undefined) return [];
        const result = actual?.[key] === undefined ? "unknown" : actual[key] === known[key] ? "match" : "mismatch";
        totals[key][result]++;
        return [{ key, expected: known[key], actual: actual?.[key], result }];
      });
      return { leg: index + 1, fields };
    });
    const split = answer.split ? {
      expected: answer.split,
      result: rows.every(row=>row?.selected) ? "separate-rows" : "incomplete",
    } : undefined;
    return { id: answer.id, sourceRows: answer.rows, results, split };
  });
  return { groups, totals };
}

if (import.meta.main) {
  const [trial, answer] = Bun.argv.slice(2);
  if (!trial || !answer) throw new Error("Usage: bun scripts/score-diary-route-trial.ts trial.json scoring-key.json");
  console.log(JSON.stringify(scoreTrial(await Bun.file(trial).json(), await Bun.file(answer).json()), null, 2));
}
