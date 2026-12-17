---
footer: RMS-6807 · blocked on rmsqa1 · 12/17/2026
pronounce: RMS-6807=R M S sixty eight oh seven, rmsqa1=R M S Q A one, QA=Q A, API=A P I, testuser010=test user oh ten, testuser100=test user one hundred
---
# RMS-6807 · Blocked: Locked-case setup not finished on rmsqa1
- **Story:** an unauthorized user must not get a locked case's subjects and offenses (UI or API)
- **Done:** a reusable setup that creates a new incident and case on QA ✓
- **Not done:** adding a subject and offense, then locking the case: the Lock/Unlock action isn't on the case toolbar (probably under More) ✗
- **Open question:** is testuser010 without Administrator Case Locking? If not, a new user and role in ESS △
- The local tour can't be imported as is: its setup is SQL against the local database
> ℹ Next: finish the setup in the app (subject, offense, lock), confirm the second user, then record.
Layout: bullets
Say: R M S sixty eight oh seven is blocked on R M S Q A one. The local tour sets up its locked case with S Q L, which can't run on Q A, so the setup has to be done in the app. Creating the incident and case works. Adding a subject and an offense and locking the case aren't finished yet, and the lock action isn't on the case toolbar. We also still need to confirm that test user oh ten lacks the administrator case locking permission.
