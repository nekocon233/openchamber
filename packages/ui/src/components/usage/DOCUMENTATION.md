# Shared quota account presentation

## Ownership

This module shapes quota groups for work status and renders Magpie accounts
for Usage Settings, desktop/mobile work status, and the VS Code quota menu.
`useQuotaStore` owns requests and runtime-scoped state. The quota runtime owns
external response parsing and source identity.

## Invariants

- Magpie preserves every reported account and window in Settings. Work Status
  hides `agy-cli` windows in the `Claude & GPT` pool and omits an account card
  left with no visible windows, error or shared balance. Each account retains
  its own vendor error; whole-request failure retains the previous runtime
  sample.
- Percentage and counted-limit windows follow `useQuotaStore.displayMode`
  (`usage` or `remaining`). Money, wallet balances, unlimited and unknown
  values retain their meaning without a guessed percentage.
- Shared balances display their source account rather than a duplicate amount.
- Account/provider/plan labels remain available in compact rows. Long labels
  truncate with their complete text in a title. Compact windows retain resets.
- The collapsed usage headline never selects a Magpie account: the gateway
  chooses that account only when it routes a request.

- Work Status shows the amount and reset on five-hour windows. The Magpie
  trend selector uses the reported duration, the recorded cycle or the raw
  window name to reserve pace labels and charts for other windows.
- A row's pace compares the account's current reading with an even spread of
  its window: the cycle is the window's length ending at its reset, and the
  reference is the share of it that has passed. The length comes from the
  reported duration, then the name (`7 days`, `Weekly`), then, for a name that
  gives none such as `Month`, the length of the recorded cycle. The label
  never waits for history to match the reading, so a row has one whenever it
  has a percentage, a reset and a length. A live pace label ends at reset. Low
  balances keep their quota tone in either display mode.
- The plot runs from left to right and includes every recorded sample and the
  current reading. The dashed line and reference text use the row's cycle.
  The popup compares the latest reading against the pace now. Selecting a
  sample compares it at its recorded time. Samples outside the cycle keep
  their actual value only. A failed refresh or reset ends the live comparison
  and leaves the historical reference intact. A row with no known reset can
  still use the recorded cycle for history. Both series follow the selected
  quota display mode.

## Decisions

### Why the row and chart share the same reset time

An increase in remaining quota can split the recorded history within a week.
Requiring a confirmed start from history hid the reference line even when
the row could calculate the pace from the window length and reset time.
The line spans exactly that window, even if the plot includes older samples.

### When the current pace redraws the row

The shared clock redraws at the even pace boundary and at reset. The latest
quota sample can therefore show a different pace as the cycle progresses
without new requests or per-second row renders.

### Why Work Status puts quota trends in a floating panel

Hover opens an anchored chart that also accepts pointer travel into its sample
control. Tap and keyboard activation open the same chart. The quota rows hold
their position and the chart mounts only while its popup is active.

The popup follows the shared clock while showing the current comparison.
Browsing recorded samples pauses those updates until the current reading returns.

### Why one account component serves all readouts

Settings and compact readouts must agree about displayed values, account
identity and partial errors. `MagpieUsage` shares that hierarchy while using
the existing Settings and work-status row primitives for their respective sizes.
