Fixtures for `aft make` (test/make.test.mjs, e2e tier):

- `app/index.html`: a static app (a Name field, Save, a confirmation). `?variant=old` is the page "as the agent saw
  it": the field's id differs and the confirmation always says "Saved Bob", so a step tried there can fail in the
  real dry run (a step to repair, or a check that can't pass).
- `jira.json`: recorded Jira REST responses for FIX-1 (`AFT_JIRA_FIXTURES`); writes go to `<copy>.posted.jsonl`,
  never the network. The tests copy it to a temp folder first.
