# Knowledge (synthetic)

Project documents and approved lessons that Miles searches. All content is synthetic.

Each file starts with front matter (`projectId`, `title`, `source`); each `## ` section becomes one searchable chunk, cited by its heading. Approved lessons use `projectId: LESSONS` and are readable by every project member.

`scripts/index-knowledge.ts` pushes these into Azure AI Search; locally they are searched in memory.
