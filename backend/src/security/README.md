# security/

Reserved for the Phase 8 hardening concerns, added only when each is built:
rate limiting, MFA, refresh-token rotation, security headers (`universal.pos.md` section 12, S1-S5).

**Documentation only.** No TypeScript lives here yet: a file nothing imports is code that is never
reached. The guards that run today stay in `../middleware/security/` (`planeGuards`,
`impersonationGuard`, `platformAuthz`); they are not moved.
