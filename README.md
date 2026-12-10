# BrinkeTask

A self-hosted, TickTick-style task manager: projects/lists, reliable reminders (Web Push) and recurring tasks.
Web first; Android later. Single-user today, multi-user ready. Authentication via OIDC only (e.g. Pocket ID).

**Status:** planning / phase 0. No application code yet.

## Documents
- [SPEC-MVP.md](SPEC-MVP.md) — MVP specification (source of truth, together with DECISIONS.md)
- [DATA-MODEL.md](DATA-MODEL.md) — data model
- [DECISIONS.md](DECISIONS.md) — decision log
- [PROCESS.md](PROCESS.md) — AI-agent development workflow
- [MODELS.md](MODELS.md) — which AI model does what
- [research/](research/) — background research (frozen, context only)
- [reviews/](reviews/) — cross-model reviews of the plan
- [design/](design/) — UI briefs, prototypes and decisions ([design/ui-decisions.md](design/ui-decisions.md))

## Planned deployment
- OCI image (Docker / Podman) with an example `compose.yaml`
- Nix flake with a native NixOS module (`services.brinketask`), tested against NixOS 26.11

## License
Not decided yet. Until a license is added, all rights are reserved.
