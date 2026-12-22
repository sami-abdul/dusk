## 1. Contracts

- [x] 1.1 Drop `rulesOnly` from `MaintenanceModelConfig`, its schemas and the server parser; load old rules-only records as no choice
- [x] 1.2 Allow a null `smartDefault`; add quota `source` and `note` to candidates; add `providerNote` to automation settings

## 2. Server

- [x] 2.1 Read provider status and `usageLimits` from the paired local T3 through `server.getConfig`
- [x] 2.2 Add the maintenance planner: candidates from catalog, T3 and kit; health and ranking rules
- [x] 2.3 Scanner uses the planner; plain reason text; never claims no room without numbers
- [x] 2.4 Automation: pick on upgrade, move to the next plan, Needs You card when none can serve, `providerNote`
- [x] 2.5 `maintenanceToAutomationPatch` without rules-only

## 3. Web

- [x] 3.1 Screen 1 copy
- [x] 3.2 Screen 3: remove the pill and rules-only switch, list every plan, logos, quota text, left-out label, tidying copy, workspace tile subtitle
- [x] 3.3 Provider logo file with sources noted
- [x] 3.4 Settings shows `providerNote`

## 4. Verify

- [x] 4.1 Tests for the planner, parser migration, scanner, automation failover and the screens
- [x] 4.2 typecheck, test, build, test:ui and `openspec validate --all --strict`

## 5. Consent and profile (review of main at 29f8b29)

- [x] 5.1 No saved plan: no automatic save, a pick card naming the preselected plan and what tidying sends, a one-tap pick in Settings, fixed rules only until then
- [x] 5.2 Setup step 3 says tidying sends message text to the chosen plan, and to another plan when it has no room
- [x] 5.3 Profile guard in the planner, in `resolveProviderHomePath` and in the runner at run time; Settings shows the paused message
- [x] 5.4 Failing tests first for both, then the gate

## 6. One send check (re-check of main at 697d725)

- [x] 6.1 Send check in `runStructuredLlm` after preparation and before each batch: current pick or a move from it, profile read again, not stopped, items still waiting
- [x] 6.2 Record the T3 profile with each pick; a pick counts only on that profile
- [x] 6.3 Setup consent only when the plan and the sentence were on screen as the person left the import step
- [x] 6.4 The same sentence on what tidying sends beside the Settings picker, on step 3 and on the card
- [x] 6.5 Failing tests first for each case, then the gate

## 7. Visible consent (review of main at a64cfa5)

- [x] 7.1 The chosen plan's name and the sentence on what tidying sends in the import step's fixed foot, by Import, said once
- [x] 7.2 Consent names the plan and the T3 profile on screen; finishing records the pick only while both match; a bare true or false counts as none
- [x] 7.3 Raise the pick card as soon as setup finishes without a pick
- [x] 7.4 The card names the Settings tab by the name the tab shows, from one shared constant
- [x] 7.5 Failing tests first, captures at 1280 by 860 and phone width with 3 and 30 projects, then the gate
- [x] 7.6 Enter on the import step imports only while the sentence and Import are fully on screen; otherwise it reveals the foot and focuses Import (browser check: pnpm test:import-enter)
- [x] 7.7 Setup ignores held Enter (repeats), on the page and on a focused button; after a reveal, Enter on step 3 waits 600 ms, while a click does not
- [x] 7.8 Enter on step 3 passes only with a record that this exact plan has been fully on screen for 600 ms on a monotonic clock, checked in the key handler; no record or another plan's record refuses and starts the clock

## 8. Profile cache fallback and the pick card (review of main at 33386f9)

- [x] 8.1 After a T3 profile change, a failed catalog refresh does not fall back to the old profile's live model list
- [x] 8.2 Finishing setup records the pick under the profile it just checked, not one read from disk again
- [x] 8.3 The pick card offers a button that opens Settings on the plan picker, and its note no longer mentions a sign-in

## 9. A plan listed under one T3 profile is never saved under another (review of main at 816461b, and W8)

- [x] 9.1 The offered plan, the settings and the provider catalog name the T3 profile they were read under; an offer from another profile is not shown
- [x] 9.2 Every change to the plan from Settings (provider, model, effort, or clearing it) names that profile, and the server refuses it with a plain message when the profile on disk is another, leaving the saved pick as it was and offering again
- [x] 9.3 A request from the page without a profile is refused; nothing falls back to the profile on disk. Setup's consent keeps naming its own profile
- [x] 9.4 An open Settings page drops a plan list from another profile and reads its settings and list again

