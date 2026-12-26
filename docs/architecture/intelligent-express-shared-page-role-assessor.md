# IEA shared page-role assessor

Status: implemented deterministic score aggregation and selection gates; per-signal scoring rules remain a separate calibration dependency.

## Responsibility boundary

The shared assessor consumes one combined page-role evidence bundle and an explicit contribution record for every observation. It:

- aggregates positive contributions and family-scoped contradiction penalties;
- enforces the existing family caps and the active raw-score ceiling of 90;
- normalizes with `round(rawScore / 90 * 100)`;
- derives High / Medium / Low / Unsupported from the normalized score;
- counts independent evidence groups using the versioned source-provenance helper, not the number of facts or evidence-family labels;
- applies the 65-point minimum, 12-point lead, two-independent-group gate, qualifying-family gate, and unresolved structural-conflict gate;
- abstains as `unknown` with an explicit reason whenever a gate fails or extraction completeness is not fully known.

The assessor is pure and deterministic. It reads only the supplied bundle and contribution records; it has no crawler, network, persistence, database, API, or Health Score dependency. Candidate confidence bands describe the numeric support score; the top-level assessment confidence is `unsupported` whenever the selected role is `unknown`, so a high-scoring but gate-blocked candidate is never presented as a high-confidence classification.

## Scoring-policy boundary

This PR does **not** invent per-signal contributions or contradiction penalties. The caller must provide a contribution record for every observation, including zero-contribution observations. These values must come from a separately versioned ruleset calibrated against executable snapshot fixtures.

The scoring policy version is required on every assessment, and each candidate result exposes the independent source groups that actually contributed positive points. The evidence schema retains the stable contradiction key so consumers can trace which single-valued predicate received a penalty.

The assessor validates the existing family caps:

| Family | Maximum positive contribution |
| --- | ---: |
| `structured_semantic_data` | 20 |
| `main_content_semantics` | 25 |
| `role_specific_content_facts` | 20 |
| `breadcrumb_hierarchy_context` | 10 |
| `internal_link_relationships` | 10 |
| `url_path_structure` | 5 |

Penalties are attached only to contradicting observations, are family-scoped, and cannot exceed positive contributions in that family. A normalized fact may contribute positively only once per candidate. Structured type and role-specific facts from the same markup source collapse to one independence group; visible main-content provenance remains a distinct group.

## Abstention and incompleteness

The assessor does not promote a role if any extraction-completeness dimension is partial or unknown. An unresolved primary structural conflict blocks selection. Cross-layer disagreement remains visible in the evidence bundle and is not silently resolved by preferring either layer; the candidate-margin gate still applies.

`other` is intentionally not inferred from the absence of known-role candidates. It requires a separate complete-page/real-page qualification contract and remains deferred. No candidate yields `unknown` with `no_supported_candidate`.

## Deferred work

- Fixture-calibrated per-signal contribution and contradiction-penalty rules.
- Snapshot-level positive, negative, ambiguous, contradictory, and incomplete fixtures for each role.
- A separate evidence contract for confidently assigning `other`.
- Site-type aggregation, which remains a separate deterministic rules engine.
