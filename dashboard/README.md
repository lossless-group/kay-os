# kay-os dashboard

A local web page for the contacts rebuild: portfolio, people who've gone quiet,
tiering batches, review, and companies. Spec:
`../context-v/specs/Email-to-Contacts-Pipeline.md`.

```bash
cd dashboard
pnpm install            # once
pnpm astro dev --background   # then open http://localhost:4321
pnpm astro dev stop
```

It listens on 127.0.0.1 only. It reads `~/.local/share/kay-os/contacts/page/data.json`
(written by `python3 contacts/rebuild.py`) and saves every choice straight into the
`decisions` table of `contacts.sqlite`, which the next rebuild applies. No contact
data lives in this folder. Uses Node's built-in `node:sqlite` (Node 22.13+).
