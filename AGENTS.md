# PrintLab · Agent workspace guide (Creality Hi & SolidCraft Edition)

PrintLab (Creality Hi & SolidCraft Edition, forked from [AFangTeam/PrintLab](https://github.com/AFangTeam/PrintLab)) targets Mac / Windows with AI coding agents (Antigravity, Codex, Claude Code), **SolidCraft** parametric CAD, and **Creality Hi** (`260 × 260 × 300 mm`, `0.4 mm` nozzle, Epoxy Resin Plate, Creality Print 7.x/8.x) alongside upstream Bambu Lab support. Follow the user's current request. Verify the project state and facts, then choose the simplest viable method.

## 3D Product Design Trigger (`3D設計で進めて`)

When the user says **`「3D設計で進めて」`** (or asks to design, iterate, or remix a 3D-printed product for Creality Hi using PrintLab + SolidCraft):

1. Activate and follow `.agents/skills/printlab-solidcraft-creality-hi/SKILL.md` (plus `docs/CREALITY_HI_SETUP.md` and `docs/SOLIDCRAFT_WORKFLOW.md`).
2. Check available Creality Hi materials & machine context first (`printlab creality doctor`, `printlab creality filaments`, `printlab context PROJECT_ID`).
3. Model parametrically in **SolidCraft** (live MCP or `solidcraft-cli`) using the Build-Check-Fix loop (`inspect.interference`, `inspect.holes`, `inspect.thickness`, `measure`, parameter rebuild check) with Creality Hi clearances and orientation rules.
4. Freeze immutable revisions in PrintLab (`printlab solidcraft import PROJECT_ID --revision vNNN --design file.sc --note "..."`) so STL/STEP/3MF/GLB, `cad_volumes.json`, and 4-view PNGs (`cover/front/right/top`) are recorded cleanly without requiring Blender.
5. Generate and strictly audit the native Creality Print 7.x/8.x `.3mf` (`printlab creality build-3mf PROJECT_ID --role ... --filament ...`), inspect `*.layout.png`, and verify `total_errors = 0` and CAD-to-3MF volume diff `≤ 0.5%`.
6. Record every design revision, test-print measurement, and next step in `decisions.md`, `printlab review`, and `printlab handoff`. Never trigger physical printing automatically.

English is the primary language for maintained project instructions. Communicate in the user's preferred language; preserve original user statements, device UI labels and historical evidence. See `docs/LANGUAGE.md` for remaining Chinese content and migration boundaries.

## First installation

During setup, run `printlab onboarding language en-GB` or `printlab onboarding language zh-CN` to match the owner's language. Use `printlab onboarding language auto` when unsure. An explicit browser choice takes priority.

Read `docs/AGENT_START.md` for setup, verification and role creation. Installation details are in `docs/SETUP.md`, third-party sources in `docs/DEPENDENCIES.md`, and device support in `docs/PRINTING.md`. Within the user's authorization, obtain third-party tools independently from their original authors and record versions and verification results. Setup downloads workbench dependencies from PyPI/npm.

The workspace root is this checkout. The Mac CLI is `./Harness/bin/printlab`; Windows uses `Harness/bin/printlab.ps1`. Check current `--help` before choosing arguments. Continue existing models, environments and user configuration.

## Every handoff

1. Read `Context/profile.md`, `Context/workflow.md`, `Context/agent-policy.json`, `Context/taste.md` and `Library/Devices/X2D/device.json`. Some files exist only after initialization.
2. For the target project, read `project.json`, `brief.md`, `decisions.md` and the handoff referenced by `latest_session`. `printlab context PROJECT_ID` gathers the shared context.
3. Report the project, current version, confirmed choices, remaining uncertainties and next action.
4. Finish with `printlab handoff`, recording results, checks, problems and next steps. Use current command help.

## Roles and persistent records

Sarah handles devices, materials, faults and accessories. Mike maintains the workbench, tools and workflow. Each object has its own task group. Prompts are in `docs/ROLES.md`. Roles share files and commands; available models depend on the user's agent environment. Create chats or delegate to subagents only when the user explicitly requests it.

Initialization creates `Context/team.md` for the actual team description. Resumable onboarding, role entry points and readback evidence live in `Context/onboarding.json`. Follow `docs/ONBOARDING.md` to find existing chats, create missing Mike/Sarah roles and read back their real introductions and shared context. An existing Sara entry is the same role under its earlier name. When the installation request explicitly includes automatic team creation, proceed; record a specific pending task if the host lacks the capability. Project assignments remain in `Review/team.md`.

Append shared notes with `workspace note` and confirm devices with `workspace device`, supplying the current hash and rereading after conflicts. Register user-confirmed inventory through `material-intake` in Bambuddy. Before image generation, run `constraints capture PROJECT_ID` to preserve device, material and requirement sources. Before CAD or slicing, use `context` to check changes and update affected design records. Unknown facts remain unverified.

- `Context/`: workflow, preferences and lessons; preferences require explicit user feedback.
- `Project/`: requirements, source models, candidates, released versions, slices, receipts and physical reviews.
- `Library/`: the user's devices, material knowledge, inspiration and sources.
- `Templates/Project/`: templates for new projects.
- `Runtime/`: local configuration, credentials, caches and third-party environments.

User data and credentials stay local. Review staged changes before committing source; exclude real device information, chats and personal records. General lessons may be shared when their reasoning applies across printers and their conditions and limits are stated. Do not turn an individual's aesthetic choices, material recipes or single-machine results into universal defaults; see `Context/lessons.md`.

## Design and printing

During design, read `printlab colors get PROJECT_ID` before proposing materials. Use the [design colors protocol](docs/DESIGN_COLORS.md) and the workspace's `colors_*` MCP tools or CLI to define concept parts, propose inventory-based palettes and reread the user's confirmed design. Preserve named mesh nodes and recheck after geometry changes. A color confirmation does not authorize printing.

Choose the workflow track in `Context/workflow.md` and `Skills/printlab-workflow/SKILL.md`: A for dimension-driven functional CAD, B for appearance-led design/remix, or C for an existing model. A and unchanged C do not require AI concepts. B follows the two image selections in `Context/image-to-print.md`, or the explicitly recorded function-first alternative. Continue completed choices; do not restart selection after a handoff. Compare real model geometry with the chosen target. Check interfaces, tolerances, insertion paths, wall thickness and loads independently. Preserve editable sources; test pieces and finished parts share interface parameters, as described in `Context/cad-master-design.md`.

All tracks retain the project ID, immutable revision, source records, real GLB/cover previews and a controlled J-numbered slice. Geometry-only 3MF imports do not preserve an author's editable color, material or slicer configuration. For final manufacture, review quality, reliability, total print time, support-removal access, material changes and post-processing. Record actual slicing comparisons using `Templates/Project/Review/x2d-final-review.md`.

Printing approval binds the specific model version, sliced file, device, materials and current clear-plate evidence. Use the same task record through `printlab approve / submit / reconcile`. Installation, modeling, slicing and tests do not operate the device. Before sending, inspect existing tasks; reconcile an unknown outcome to avoid a duplicate print. Before configuring permissions, run `printlab dispatch-plan` with the confirmed model, feeding route and user choices. Evaluate Bambuddy first and recommend only the permissions it needs. Explain the effect of LAN Only / Developer Mode on cloud features and let the user choose. If permission is declined, the combination is unsupported or preflight fails, prepare the official Studio fallback described in `docs/PRINTING.md`; if Studio automation remains unavailable, hand off to manual sending. Unknown upload, queue or send results must be reconciled before changing routes. See `Context/official-studio-dispatch.md`.

After the device finishes, inspect the physical part. Record acceptance only after the user confirms fit, appearance, strength or actual use.

For Studio errors `noWindowsAvailable`, `timeoutReached` or `Computer Use is not active`, read `docs/STUDIO_COMPUTER_USE.md`. Attempt at most one lightweight window-recovery round, with one action per call. Reuse a correct existing slice; prefer a verified official CLI when slicing is needed. On Mac, the general `studio-bridge windows / recover / open-file / open-panel` commands can reach send preparation. Do not apply X2D final-send automation or an AMS queue route to an A1 without AMS / using Ext. Record manual handoff separately from automatic dispatch. Reconcile an unknown result rather than resending through another tool.

## Third-party sources and publishing

Follow `docs/DEPENDENCIES.md`. Obtain third-party code, skills, weights, author models, applications and plugins independently from their original projects, retaining author attribution and licenses. PrintLab's noncommercial license covers only its original code and documentation. Publishing a model is a separate user request: check each model's sources and permissions.

## Existing apps and account synchronization

Before setup, record the Handy, Studio, Bambu Cloud and MakerWorld features the user already relies on. Preserve logins, network mode and existing credential scopes. Create a dedicated read credential for PrintLab. If the user needs cloud features, explain the specific effects of LAN Only / Developer Mode and confirm the chosen route. Use `docs/SYNC_TROUBLESHOOTING.md` to check history/collection sources, coverage dates and continued operation of existing apps. Importing old account history and MakerWorld account collections remains outside the current scope. Recover missing archive images with `printlab history-recover` as described in `docs/PREVIEW_RECOVERY.md`, recording sources and counts.
