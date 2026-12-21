## 1. Contracts

- [ ] 1.1 Drop `rulesOnly` from `MaintenanceModelConfig`, its schemas and the server parser; load old rules-only records as no choice
- [ ] 1.2 Allow a null `smartDefault`; add quota `source` and `note` to candidates; add `providerNote` to automation settings

## 2. Server

- [ ] 2.1 Read provider status and `usageLimits` from the paired local T3 through `server.getConfig`
- [ ] 2.2 Add the maintenance planner: candidates from catalog, T3 and kit; health and ranking rules
- [ ] 2.3 Scanner uses the planner; plain reason text; never claims no room without numbers
- [ ] 2.4 Automation: pick on upgrade, move to the next plan, Needs You card when none can serve, `providerNote`
- [ ] 2.5 `maintenanceToAutomationPatch` without rules-only

## 3. Web

- [ ] 3.1 Screen 1 copy
- [ ] 3.2 Screen 3: remove the pill and rules-only switch, list every plan, logos, quota text, left-out label, tidying copy, workspace tile subtitle
- [ ] 3.3 Provider logo file with sources noted
- [ ] 3.4 Settings shows `providerNote`

## 4. Verify

- [ ] 4.1 Tests for the planner, parser migration, scanner, automation failover and the screens
- [ ] 4.2 typecheck, test, build, test:ui and `openspec validate --all --strict`
