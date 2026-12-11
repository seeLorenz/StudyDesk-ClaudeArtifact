# Daily digest

An optional summary of the student's StudyDesk for a device of their own: a Raspberry Pi's morning overview, a home screen widget, anything that can run a small script. Off unless the student turns it on in the StudyDesk chat.

## What was agreed (2026-12-11)

- **The nightly run sends it.** It already has everything at the end of the night, so the digest costs no extra Claude call and is ready by morning.
- **It goes to a private GitHub repository the student owns**, as one file, `digest.json`. The device reads it with a fine-grained token that can only read that one repository.
- **It's encrypted to the device.** The device makes an X25519 key pair once (`tools/digest.py keygen`); the student gives StudyDesk the public key. Each night the digest is sealed with a fresh key (X25519, HKDF-SHA256, AES-256-GCM, Web Crypto only), so the repository only ever holds ciphertext. Only the device's private key opens it. Nothing that can decrypt it lives in StudyDesk, the cloud environment or GitHub.
- **Honest by count.** Each quest says how many parts were handed in and how many problems were graded and solved, so a day with nothing handed in reads "0 of 4", never "done". `generatedAt` shows when the night made it: an old one means the nightly run didn't run since.

*Rejected:* a claude.ai session token on the device to scrape the StudyDesk page (it opens the whole Claude account if it leaks, expires, needs a full browser since the page fills itself in by script, and automated logins are a gray area); a push service like ntfy (another host to allow in the environment, and its messages don't keep); a secret gist (GitHub tokens for gists can't be limited to one gist).

## What's in it

`src/routine/digest.ts`, type `Digest`:
- `log`: tonight's log, as the student sees it in StudyDesk.
- `quests`: the last 7 days' quests: parts, handed in, dismissed, problems, graded, solved.
- `tomorrow`: courses, minutes, part titles, and the study times picked for the calendar.
- `ahead`: homework (marked `noSheet` when StudyDesk doesn't have the sheet), exams, quizzes and the student's dated to-dos in the next 14 days.
- `todo`: open items on Organize's To do.

## How it's sent

After tonight's results are computed and before they're saved, the program prints two steps for the session: read the file's current version (`curl` to the GitHub contents API), then write the sealed digest. The token is either a network secret of the StudyDesk environment for `api.github.com` (the session never sees it) or the environment variable `STUDYDESK_DIGEST_TOKEN`, which the printed command names but never prints. If the write fails, tonight's log says so, with GitHub's reason, so the student sees it in the morning.

The nightly task's prompt lists every kind of step the session may do, and older tasks don't list this one. So when the digest is on and the task's prompt is older (`schedule.prompt` below 2), the page makes the task again, the same way as after a time change.

## Setting it up

The StudyDesk chat walks the student through it (`DIGEST_SETUP`) and saves it with `set_digest` (repository and public key, or "off"). Tokens are never pasted into the chat.
