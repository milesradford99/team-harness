<!-- The rules are in AGENTS.md; scripts/governance/check-pr.ts checks this description. Comments can be deleted, headings have to stay.
     Write in English or Chinese. The Chinese headings of earlier descriptions still work.
     A small change only needs "Summary" and "How it was checked"; delete the other sections. -->

## Summary

<!-- Two or three sentences: whose problem this solves and what is different after merging. No names from the code. -->

- **Size**: <!-- small / medium / large, see AGENTS.md -->
- **Needs your attention**: <!-- What the maintainer has to decide, or only a person can check (how it feels, the real Feishu). "None" if there is nothing -->
- **Related**: <!-- Issues, D-xx, INV-xx. "None" if there is nothing -->

## How it was checked

<!-- What you did and what you saw. For a bug, how it failed before the fix; for a change in the interface, screenshots; for an invariant, the result of breaking it on purpose. Give commands the maintainer can run. -->

## Final design

<!-- Quote the original request first (the maintainer's words, an issue or a decision), then say what was really built and how it works.
     Explain every difference from the request; if there is none, write "As requested". -->

## Decisions made by the agent

<!-- Everything the maintainer did not say and you decided, including what you decided not to do and matters of taste (wording, layout, how much to show). The most important first, without pure implementation details.
     Write for someone who has not read the code: what they will see in which situation, without names from the code.
     "None" if there are none. After the table, say which one you are least sure about and why. -->

| Decision | Alternatives considered | Why this one | Cost of changing it back |
|---|---|---|---|

## Long-term effect on the architecture

<!-- New or deeper dependencies, conventions and data formats; what becomes easier and what harder; what would be a reason to undo it.
     If there is no effect, say why. -->

## Research

<!-- Which approaches were compared, their advantages and costs, and what the main conclusions rest on. Link the sources: official documentation, standards, upstream code or findings in docs/evidence.md, only what you opened and read.
     One useful source is enough. If there is nothing outside to look up, write "Not applicable: reason". -->

| Approach | Advantages and costs | Source |
|---|---|---|

## Coverage

<!-- Which situations were considered: errors, concurrency, restarts, upgrades, both platforms, both agents, direct mode, as far as they matter here.
     List what is not covered: what would happen, and when it will be dealt with. -->
