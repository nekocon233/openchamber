# Shared quota account presentation

## Ownership

This module shapes quota groups for work status and renders Magpie accounts
for Usage Settings, desktop/mobile work status, and the VS Code quota menu.
`useQuotaStore` owns requests and runtime-scoped state. The quota runtime owns
external response parsing and source identity.

## Invariants

- Magpie preserves every reported account and window. Each account retains its
  own vendor error; whole-request failure retains the previous runtime sample.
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
- Rows compare the latest matching quota sample with the current elapsed
  cycle time. A live pace label ends at reset. Low balances keep their quota
  tone in either display mode.
- The plot follows time from left to right. Both series and sample readouts
  follow the selected quota display mode. The default popup uses the row's
  current-cycle comparison and shows the timestamp of the actual reading.
  Inspecting a sample compares it at its recorded time. A stale or expired
  cycle can still show its historical readings.

## Decisions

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
