-- Feature 2, kickoff with past lessons: prerequisites, due dates and kickoff drafts.
-- Applied once by migrateDatabase (packages/core/src/sqlRepo.ts) and recorded in SchemaMigration.

-- The original CHECK on Record.Kind has a generated name: find it, then replace it with a named one.
DECLARE @ck sysname = (
  SELECT TOP 1 cc.name
  FROM sys.check_constraints cc
  JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
  WHERE cc.parent_object_id = OBJECT_ID(N'dbo.Record') AND c.name = N'Kind'
);
DECLARE @drop nvarchar(400) = N'ALTER TABLE Record DROP CONSTRAINT ' + QUOTENAME(@ck);
IF @ck IS NOT NULL EXEC sp_executesql @drop;
ALTER TABLE Record ADD CONSTRAINT CK_Record_Kind CHECK (Kind IN ('requirement', 'decision', 'prerequisite', 'task', 'risk', 'lesson'));
ALTER TABLE Record ADD DueDate date NULL;

-- A kickoff draft holds the model's proposal until the project manager or deputy decides on the card.
CREATE TABLE KickoffDraft (
  Id          nvarchar(16)  NOT NULL PRIMARY KEY,
  ProjectId   nvarchar(32)  NOT NULL REFERENCES Project (Id),
  Status      nvarchar(16)  NOT NULL CHECK (Status IN ('proposed', 'approved', 'rejected')),
  ItemsJson   nvarchar(max) NOT NULL,
  ProposedBy  nvarchar(32)  NOT NULL REFERENCES AppUser (Id),
  DecidedBy   nvarchar(32)  NULL REFERENCES AppUser (Id),
  DecidedAt   datetime2     NULL,
  ResultJson  nvarchar(max) NULL,
  CreatedAt   datetime2     NOT NULL DEFAULT SYSUTCDATETIME()
);
CREATE SEQUENCE KickoffDraftSeq START WITH 1;
GO

CREATE VIEW Prerequisite AS SELECT Id, ProjectId, Title, Detail, Status, DueDate, Source, PlannerTaskId FROM Record WHERE Kind = 'prerequisite';
GO
ALTER VIEW Task AS SELECT Id, ProjectId, Title, Status, DueDate, Source, PlannerTaskId FROM Record WHERE Kind = 'task';
GO
