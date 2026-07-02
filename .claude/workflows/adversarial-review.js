export const meta = {
  name: 'adversarial-review',
  description: 'Standardized exhaustive adversarial review: N independent dimension critics attack an artifact from orthogonal angles → every finding is adversarially refuted by a skeptic → ranked survivors only. The refute pass kills confident-but-wrong findings so what survives is real.',
  whenToUse: 'Before locking in any design, architecture, or substantial change you want rigorously stress-tested. Pass args.target (what to review + file paths) and optionally args.dimensions (the attack angles). Defaults to a generic architecture-review dimension set.',
  phases: [
    { title: 'Critique', detail: 'independent dimension critics attack the artifact' },
    { title: 'Refute', detail: 'a skeptic tries to kill each finding; survivors only' },
  ],
}

// ---- inputs (via args) -------------------------------------------------------
// args.target      : string — REQUIRED. Prose describing what to review + the exact
//                    file paths / section anchors the critics must open and read.
// args.dimensions  : [{key, focus}] — optional. The orthogonal attack angles. If
//                    omitted, a generic architecture-review set is used.
// args.framing     : string — optional extra framing appended to every prompt
//                    (e.g. "this is a DESIGN review — 'not implemented' is not a finding").
const TARGET = (args && args.target) || 'ERROR: no args.target provided. Pass {target, dimensions?}.'
const FRAMING = (args && args.framing) || ''

const DEFAULT_DIMENSIONS = [
  { key: 'correctness', focus: 'Logic/algorithm/geometry/math errors: find a concrete case (specific inputs) where the design produces a wrong result. Do the arithmetic explicitly.' },
  { key: 'interface-sufficiency', focus: 'Does each interface actually carry enough state to implement what it claims? Find a required computation that the interface cannot express from its inputs (a leak / missing parameter).' },
  { key: 'hidden-coupling', focus: 'Does a change the design claims is "localized" actually ripple? Find coupling the design asserts is absent — where swapping the intended-swappable part forces edits elsewhere.' },
  { key: 'reversibility-overclaim', focus: 'Stress every "we can change this later without a rewrite" claim. What real, plausible future change STILL forces a rewrite despite the seam/abstraction? Is the boundary drawn around the churning decision or a stable one?' },
  { key: 'lifecycle-completeness', focus: 'What lifecycle concern is omitted: cancellation, concurrency, teardown/leaks, dispose ordering, error propagation, edge states? Which has no home in the design?' },
  { key: 'test-contract-gaps', focus: 'Is the verification story sufficient? Enumerate concrete behaviors NOT pinned by the proposed tests that could silently regress. Name the behavior and the exact scenario.' },
  { key: 'api-dx', focus: 'Naming collisions, incoherent abstraction boundaries, impedance mismatches, DX cliffs, wrong seam count (too many = indirection tax; too few = churn with no seam).' },
  { key: 'frame-challenge', focus: 'Challenge the WHOLE meta-strategy. Steelman the two opposite failure modes (over-engineered vs under-engineered) and deliver a verdict on which trap this design is actually in.' },
]
const DIMENSIONS = (args && Array.isArray(args.dimensions) && args.dimensions.length) ? args.dimensions : DEFAULT_DIMENSIONS

// ---- schemas -----------------------------------------------------------------
const FINDINGS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['dimension', 'findings'],
  properties: {
    dimension: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['title', 'severity', 'claim', 'where', 'failure_scenario', 'proposed_fix'],
        properties: {
          title: { type: 'string', description: 'short handle, <=8 words' },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          claim: { type: 'string', description: 'the defect in one precise sentence' },
          where: { type: 'string', description: 'section / interface / line the finding anchors to' },
          failure_scenario: { type: 'string', description: 'concrete inputs/state → wrong outcome or forced rewrite' },
          proposed_fix: { type: 'string', description: 'the smallest change that resolves it' },
        },
      },
    },
  },
}
const VERDICT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['verdict', 'reasoning', 'corrected_severity'],
  properties: {
    verdict: { type: 'string', enum: ['confirmed', 'refuted', 'partial'], description: 'refuted = misreads the artifact, speculative, or already handled; partial = real but overstated/mis-scoped; confirmed = a real defect' },
    reasoning: { type: 'string', description: 'why — cite the specific artifact text/code that confirms or refutes' },
    corrected_severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'none'] },
    steelman: { type: 'string', description: 'if partial/confirmed, the strongest correctly-scoped version; else empty' },
  },
}

// ---- pipeline: critique each dimension, then refute each finding it raises ----
phase('Critique')
const perDimension = await pipeline(
  DIMENSIONS,
  (d) => agent(
    `${TARGET}\n\n${FRAMING}\n\nYOU ARE the "${d.key}" critic. Your ONLY job is this dimension:\n${d.focus}\n\n` +
    `Read the ACTUAL artifact first (open the files named in the target; do NOT critique from paraphrase). Then report ONLY defects in YOUR dimension. Every finding needs a concrete failure scenario with actual inputs/state, not a vague worry. Quote or cite the exact text you're attacking. Prefer 1–4 sharp findings over a long weak list; report zero if the dimension is genuinely clean.`,
    { label: `critic:${d.key}`, phase: 'Critique', schema: FINDINGS_SCHEMA }
  ),
  (result, d) => {
    if (!result || !result.findings || result.findings.length === 0) return []
    return parallel(result.findings.map((f) => () =>
      agent(
        `${TARGET}\n\n${FRAMING}\n\nYou are an ADVERSARIAL SKEPTIC. A "${d.key}" critic raised this finding. Your job is to REFUTE it — show it is wrong, misreads the artifact, is already handled, or is speculative. Open the ACTUAL artifact and check the finding against the real text; do not trust the finding's own characterization.\n\n` +
        `FINDING:\n  title: ${f.title}\n  severity(claimed): ${f.severity}\n  claim: ${f.claim}\n  where: ${f.where}\n  failure_scenario: ${f.failure_scenario}\n  proposed_fix: ${f.proposed_fix}\n\n` +
        `Rules: default to REFUTED if the finding misreads the artifact, is addressed elsewhere, or cannot be tied to a concrete failing scenario in the real text. CONFIRMED only if it survives your hardest attempt to kill it. PARTIAL if a real but narrower/less-severe issue is in there. Cite specific text/lines in your reasoning.`,
        { label: `refute:${d.key}:${f.title.slice(0, 24)}`, phase: 'Refute', schema: VERDICT_SCHEMA }
      ).then((v) => ({ dimension: d.key, finding: f, verdict: v }))
    ))
  }
)

const all = perDimension.flat().filter(Boolean)
const survivors = all.filter((x) => x.verdict && (x.verdict.verdict === 'confirmed' || x.verdict.verdict === 'partial'))
const refuted = all.filter((x) => x.verdict && x.verdict.verdict === 'refuted')
const sevRank = { critical: 0, high: 1, medium: 2, low: 3, none: 4 }
survivors.sort((a, b) => (sevRank[a.verdict.corrected_severity] ?? 5) - (sevRank[b.verdict.corrected_severity] ?? 5))
log(`Critique complete: ${all.length} findings raised, ${survivors.length} survived refutation, ${refuted.length} refuted.`)

return {
  counts: { dimensions: DIMENSIONS.length, raised: all.length, survived: survivors.length, refuted: refuted.length },
  survivors: survivors.map((s) => ({
    dimension: s.dimension, title: s.finding.title,
    claimed_severity: s.finding.severity, corrected_severity: s.verdict.corrected_severity, verdict: s.verdict.verdict,
    claim: s.finding.claim, where: s.finding.where, failure_scenario: s.finding.failure_scenario,
    proposed_fix: s.finding.proposed_fix, skeptic_reasoning: s.verdict.reasoning, steelman: s.verdict.steelman,
  })),
  refuted_titles: refuted.map((r) => ({ dimension: r.dimension, title: r.finding.title, why: r.verdict.reasoning })),
}
