# Y01-S shared season interface

Producer: GPT-6.1 Sol (high), November 28, 2026. This is the proposed frozen
interface for coordinator acceptance, then Y01-U consumption. All JSON here is
synthetic; none is a converted production database. No UI behavior is implemented
by this lane. Use [the season requirements](../../../../docs/SEASON_ROLLOVER.md)
for the broader UI/storage obligations.

## Data contract

`seasonYear` is an integer from 2000 through 2100. It controls **current** weeks,
including when every current week is unknown and `lastUpdated` is still in 2026.
`lastUpdated` is only an edit date. `lastSeason.year` is a valid earlier integer
year and controls only that historical block. Historical dates are never shifted.
All IDs and ordering remain stable; no aliases or merges are generated.

Confirmed current values keep the existing field paths. Unknown means omitted,
null, blank text, or an empty collection. Numeric zero and boolean false are
known values. In particular, `cost.perWeek: 0` is free, `cost.financialAid: false`
is a known no-aid fact, and `waitlist: false` is a known negative claim; they must
not be tested using JavaScript truthiness. For boolean fields, a current `false`
and an applicable current `confirmedAbsent` marker both represent confirmed
negative information and suppress historical positive fallback. They are
alternative encodings: do not store both for one path. Prefer existing boolean
`false` for aid/waitlist when that field already has a boolean value; use absence
markers for fields such as extended care that otherwise use text/null. UI labels
must describe the field's negative meaning rather than printing `false`.

`waitlist` is polymorphic: existing records include `{status, notes}` objects;
synthetic fixtures also include boolean and string values. Y01-U must render
boolean negatives/positives, strings and structured status/notes independently,
with the appropriate season label. In particular, `{status: "unknown", notes:
"Contact provider"}` preserves uncertain context; object presence is not evidence
that a program is full or has a waitlist. Do not stringify objects as
`[object Object]` or infer availability from object truthiness.

Presence for an opaque value such as `waitlist` is structural: `{}` is unknown,
while `{status: null, notes: ""}` is a nonempty record preserved as context, even
though it establishes no availability claim. This same rule is used for absence
conflicts, retaining history, and historical-field reporting. Normalize such a
record to null/empty before adding `confirmedAbsent`; otherwise the existing
record conflicts with the absence marker. For the field-group objects
`ages`, `dates` and `cost`, history/report usefulness instead checks their member
values because the individual members are the seasonal facts. An object
containing only null/blank/empty members is retained within an otherwise useful
snapshot for fidelity, but that empty group is omitted from `historicalFields`.

**Confirmed absence:** optional `confirmedAbsent: ["dates.extendedCare"]` on the
camp, with the named current field omitted/null/blank/empty. Each entry is one
exact dotted path. It suppresses fallback for that field alone, represents a
verified current-season absence, and does not certify sibling fields. A populated
value and an absence marker for the same path is invalid. Do not encode unknown
as absence. A no-care statement belongs here, rather than as ambiguous null.
A later current value must remove the matching absence marker; a new absence
must clear that current value. Keep supporting season/source evidence in the
research batch report; this small representation does not invent a new
field-evidence database.

Supported paths:

- `dates.weeks`, `dates.hours`, `dates.extendedCare`, `dates.sessionLength`,
  `dates.weeksPerSession`
- `cost.perWeek`, `cost.notes`, `cost.financialAid`
- `registration.opens`, `registration.deadline`
- `ages.min`, `ages.max`, `description`, `notes`, `waitlist`

`lastSeason` uses these same nested field paths plus `year`, optional original
`source`, and optional `confirmedAbsent`. It is historical context, not current
verification. Resolve each displayed field independently in this order:

| Condition for a field | Resolution | Provenance |
| --- | --- | --- |
| Populated current value (including 0/false) | Current value; never choose a more convenient historical match | `seasonYear`, current |
| Current path in `confirmedAbsent` | Confirmed absence; suppress only that field's fallback | `seasonYear`, current absent |
| No current fact, populated historical value | Historical context, with its year adjacent to that value | `lastSeason.year`, historical |
| No current fact, historical path in historical `confirmedAbsent` | Historical absence context only; current remains pending | `lastSeason.year`, historical absent |
| None of the above | Pending/unknown | `seasonYear`, unknown |

Current and historical facts cannot conflict with their own absence markers.
Historical fallback is display/browsing context only. Strict-current filters,
week filters, assignment grids, and confirmed planner totals use only appropriate
current facts. A care claim without a time never proves a threshold. Ordinary
hours and extended care resolve independently; a current no-care marker does
not suppress confirmed ordinary hours or their independently valid time match.
Historical weeks may be shown as history, but must never populate a current
week filter or assignment grid.

## Per-field rollover policy

| Source field | Current target | Historical disposition |
| --- | --- | --- |
| `ages` (min/max, including 0) | `{}`; reconfirm eligibility | Entire old object |
| `dates` (weeks, hours, care, sessionLength, weeksPerSession) | `{}`; all current dates/times/structure pending | Entire old object, dates unchanged |
| `cost` (perWeek, notes, financialAid, including 0/false) | `{}`; reconfirm price, qualifications and aid | Entire old object |
| `registration.opens`, `.deadline` | null if originally present; otherwise omitted | Entire old registration object |
| `registration.url` | Retain contact endpoint, not verified availability | Copy in old registration object |
| `description`, top-level `notes`, `waitlist` | null if originally present; otherwise omitted | Preserve exact old value, including false |
| `confirmedAbsent` | Remove; absence applies to the source year only | Preserve in the old block |
| `source` | Preserve exactly, including original `lastVerified` | Copy when a historical block is retained |
| `incomplete` | Recompute actual current dates/cost/hours/ages/registration gaps | Not historical evidence; not copied |
| `id`, `name`, `organization`, `location`, `category`, top-level `version` | Preserve | Full byte-exact source archive |
| `seasonYear`, `lastUpdated`, `totalCamps` | Set target season, actual execution edit date, preserve count | Full source archive |

No stable metadata is newly verified by rollover. Every record appears in the
JSON review list to reconfirm seasonal content and check identity, location,
category and URLs. Unknown additional keys in dates/cost/ages are moved with
their whole seasonal object, avoiding silent current carry-forward. Unknown
registration keys cause refusal in `prepare` and therefore in every CLI/function
transition or repeat; categorize them before extending the contract.
No other new top-level seasonal fields should be introduced without extending
this policy.

Retain a historical block when **any** seasonal value or confirmed absence is
useful, including free price, hours only, care only, registration only, prose,
age/aid only, and false. A registration URL alone does not establish a seasonal
fact. Unknown members within a useful block are retained too. If a later source
season has no useful current facts, keep an already-useful older `lastSeason`;
if it has useful facts, the source season becomes `lastSeason` and the older
block remains in the full source archive. There is no merged history of facts
from different years under a single `lastSeason.year`.

D02 remains deferred. Real temporary-copy verification preserves all four IDs:
`brains-motion-umass-stem`, `brains-and-motion-umass`,
`ymca-greater-springfield-stony-brook-acres`, `stony-brook-acres-camp`.
Their conflicting/unsettled historical facts remain separate; fallback must
carry the [archive limitations](../../../../data/2026/README.md). This interface
makes no identity/alias decision.

## Fixture inventory and expected resolution

- `legacy-2026.json`: eight records, no seasonYear; full free-price/session/prose
  record, hours-only, care-only, registration-only, dates-only, age/false-aid/prose,
  unknown, and confirmed-absence-only cases.
- `empty-2027.json`: conservative conversion of that fixture; no current facts,
  year 2027 despite edit date 2026-11-28; seven useful historical blocks and one
  genuinely unknown record. Representative output, with fixed edit date.
- `partial-2027.json`: current and historical facts mixed intentionally.

Expected `partial-2027.json` cases:

| Camp/path | Expected |
| --- | --- |
| `free-full / cost.perWeek` | Current 2027 $100; 2026 $0 cannot override price filtering or totals |
| `free-full / dates.hours` | Current 2027 9am–4pm |
| `free-full / dates.extendedCare` | Confirmed absent 2027; suppress 2026 8am–5pm care only |
| `free-full / dates.weeks` | Current 2027-07-05; historical 2026-07-06 stays historical |
| `free-full / dates.weeksPerSession` | Historical 2026 span 2; never use as confirmed 2027 assignment span |
| `hours-only / dates.hours` | 2027 pending; historical 2026 9am–3pm |
| `hours-only / cost.perWeek` | Current 2027 $0; valid known free value |
| `care-only / dates.extendedCare` | 2027 pending; historical 2026 8am–5pm |
| `registration-only / registration.opens` | 2027 pending; historical 2026 rolling admission |
| `age-aid-prose / cost.financialAid` | 2027 pending; historical 2026 false (known no aid) |
| `unknown / any seasonal path` | Pending, no fallback |
| `absence-only / dates.extendedCare` | 2027 pending; historical 2026 confirmed absence is historical only |

## CLI and safety contract

```sh
# Read-only validation (legacy default remains supported).
python3 scripts/check_data.py
python3 scripts/check_data.py --input scripts/fixtures/Y01/partial-2027.json
python3 scripts/check_data.py --input scripts/fixtures/Y01/empty-2027.json --missing-queue

# Every mutating example uses a temporary input and archive.
workdir=$(mktemp -d)
cp scripts/fixtures/Y01/legacy-2026.json "$workdir/camps.json"
python3 scripts/rollover_season.py --input "$workdir/camps.json" --archive "$workdir/2026.json" --target-season 2027 --legacy-2026 --dry-run
python3 scripts/rollover_season.py --input "$workdir/camps.json" --archive "$workdir/2026.json" --target-season 2027 --legacy-2026
python3 scripts/rollover_season.py --input "$workdir/camps.json" --archive "$workdir/2026.json" --target-season 2027

python3 -m unittest discover -s scripts -t scripts -v
node scripts/test_ui_care_sort.js
```

`--target-season` and `--archive` are required. `--input` defaults to active data,
so fixture/review work **must** explicitly select a temporary copy. Only
consecutive forward transitions are supported. An already-target-season explicit
dataset validates and returns `already-complete` without modifying anything,
including partially populated current-season data; its archive is not read or
changed on this no-op. This is idempotence, not proof of past archive provenance.

Missing source season metadata is refused unless `--legacy-2026` explicitly
attributes a validated legacy file to 2026. That flag is invalid on explicit
metadata. Legacy initialization never infers season from the clock or edit date;
it strictly checks every current week against 2026, including when `lastUpdated`
is absent or says 2027. Programmatic `validate_data` accepts keyword options
`require_explicit` and `legacy_year`, and `prepare` uses that same explicit
context for all source validation and warning generation. Ordinary legacy
validator mode retains the preexisting edit-year warning behavior; new explicit-season
mode rejects wrong-year weeks and validates history against its own year.
May–September range anomalies remain warnings. Missing/invalid explicit metadata,
malformed structure, count/ID issues and incompatible field types are errors.

Before clearing, an existing archive must match **all source bytes exactly**;
semantically equal but differently serialized input is deliberately refused.
A different archive is never overwritten. A missing archive is atomically
created as an exact source copy with the source permission bits, then a
staged/fsynced new input replaces the active copy atomically with the same bits.
A preexisting matching archive retains its own permissions. Parent directories
must already exist; input/archive cannot resolve to the same file. Staging is cleaned on failure. A failure after
archive creation can leave that valid archive present, with the original input
intact; retry is safe. The two files are not a single filesystem transaction.
Source and archive bytes are rechecked immediately before replacement; this is
an offline single-writer workflow, not a cross-process locking protocol.

Dry runs validate and report archive action without creating directories, files,
source snapshots or local bytecode caches. A missing archive parent is rejected
in both dry-run and real transitions; a dry run does not offer to create it.
Reports are JSON on stdout, errors on stderr with exit status 1; success is 0. Reports contain source/target season,
paths, dry-run flag, archive action (when transitioning), preserved policy,
warnings, and per-record cleared/historical fields plus review reasons.
`historicalFields` lists useful fields from the actual retained `lastSeason`,
including older carried context when the source season has no facts; null/empty
source keys and a registration URL alone are omitted from that list. Repeated
no-op reports contain an empty review list and omit transition-only fields.

`check_data.missing_fields` / `--missing-queue` still derive gaps from current
fields, count zero as known and ignore historical fallback. A confirmed absence
for a tracked path is known rather than an unresearched gap; it does not imply
completeness of the other members of that object. Legacy saved queue bytes are
unchanged. Staleness still uses untouched source verification dates and does
not certify any newly current facts.

## U03b retention update (December 3)

The legacy source still contains all eight IDs, including zero-fact `unknown`.
Incoming 2027 fixtures have seven: `unknown` remains in the exact outgoing
archive and is pruned from current browsing. At 2028 rollover, 2026-only
context expires and records without canonical 2027 values/absences retire.
Pricing paths, zero and false qualify; metadata and registration URLs do not.
Canonical rollover uses `--manifest data/archives.json` with
`--archive data/SOURCE_YEAR/camps.json`. Archive creation precedes index
replacement and active replacement. Failure before active commit restores the
prior index; an exact immutable archive can safely remain for retry.
