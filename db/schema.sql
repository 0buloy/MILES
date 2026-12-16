-- Miles project memory (Azure SQL Database).
-- One Record table holds requirements, decisions, tasks, risks and lessons; one Link table connects them.
-- An impact trace is a recursive query over Link (see TRACE_SQL in packages/core/src/sqlRepo.ts).
-- This is the base schema; later changes are run-once files in db/migrations/ (see migrateDatabase).

CREATE TABLE AppUser (
  Id           nvarchar(32)  NOT NULL PRIMARY KEY,
  DisplayName  nvarchar(200) NOT NULL,
  Alias        nvarchar(64)  NOT NULL UNIQUE,
  AadObjectId  nvarchar(64)  NULL
);
CREATE UNIQUE INDEX IX_AppUser_AadObjectId ON AppUser (AadObjectId) WHERE AadObjectId IS NOT NULL;

CREATE TABLE Project (
  Id             nvarchar(32)  NOT NULL PRIMARY KEY,
  Name           nvarchar(200) NOT NULL,
  Customer       nvarchar(200) NOT NULL,
  Mailbox        nvarchar(200) NOT NULL,
  GoLive         date          NOT NULL,
  GroupId        nvarchar(64)  NULL,  -- Microsoft 365 group
  PlannerPlanId  nvarchar(64)  NULL   -- Microsoft Planner plan
);

-- ProjectId '*' marks a cross-project role (PMO). Roles: pm, deputy, member, pmo.
CREATE TABLE ProjectRole (
  ProjectId  nvarchar(32) NOT NULL,
  UserId     nvarchar(32) NOT NULL REFERENCES AppUser (Id),
  Role       nvarchar(16) NOT NULL CHECK (Role IN ('pm', 'deputy', 'member', 'pmo')),
  PRIMARY KEY (ProjectId, UserId, Role)
);

CREATE TABLE Record (
  Id             nvarchar(64)   NOT NULL PRIMARY KEY,
  Kind           nvarchar(16)   NOT NULL CHECK (Kind IN ('requirement', 'decision', 'task', 'risk', 'lesson')),
  ProjectId      nvarchar(32)   NOT NULL REFERENCES Project (Id),
  Title          nvarchar(400)  NOT NULL,
  Detail         nvarchar(max)  NULL,
  Source         nvarchar(400)  NOT NULL,
  Status         nvarchar(32)   NULL,
  Severity       nvarchar(16)   NULL,
  DecidedOn      date           NULL,
  PlannerTaskId  nvarchar(64)   NULL,
  -- Lessons only
  Product        nvarchar(100)  NULL,
  Phase          nvarchar(100)  NULL,
  IssueType      nvarchar(100)  NULL,
  ApprovedBy     nvarchar(32)   NULL REFERENCES AppUser (Id)
);
CREATE INDEX IX_Record_Project_Kind ON Record (ProjectId, Kind);

CREATE TABLE Link (
  FromId    nvarchar(64) NOT NULL REFERENCES Record (Id),
  ToId      nvarchar(64) NOT NULL REFERENCES Record (Id),
  LinkType  nvarchar(32) NOT NULL CHECK (LinkType IN ('implemented_by', 'decided_by', 'blocks', 'has_risk', 'learned_from')),
  PRIMARY KEY (FromId, ToId, LinkType)
);
CREATE INDEX IX_Link_To ON Link (ToId);

-- Change requests are the audit trail: who proposed, confirmed and decided, and when.
CREATE TABLE ChangeRequest (
  Id                       nvarchar(16)   NOT NULL PRIMARY KEY,
  ProjectId                nvarchar(32)   NOT NULL REFERENCES Project (Id),
  Title                    nvarchar(200)  NOT NULL,
  SourceText               nvarchar(4000) NOT NULL,
  CandidateRequirementIds  nvarchar(400)  NOT NULL,  -- JSON array
  RequirementId            nvarchar(64)   NULL REFERENCES Record (Id),
  Status                   nvarchar(16)   NOT NULL CHECK (Status IN ('proposed', 'confirmed', 'approved', 'rejected')),
  ImpactJson               nvarchar(max)  NULL,
  Explanation              nvarchar(max)  NULL,
  ProposedBy               nvarchar(32)   NOT NULL REFERENCES AppUser (Id),
  ConfirmedBy              nvarchar(32)   NULL REFERENCES AppUser (Id),
  DecidedBy                nvarchar(32)   NULL REFERENCES AppUser (Id),
  DecidedAt                datetime2      NULL,
  PlannerTaskId            nvarchar(64)   NULL,
  CreatedAt                datetime2      NOT NULL DEFAULT SYSUTCDATETIME()
);
CREATE SEQUENCE ChangeRequestSeq START WITH 1;
GO

-- Readable views matching the blueprint's table names.
CREATE VIEW Requirement AS SELECT Id, ProjectId, Title, Detail, Source FROM Record WHERE Kind = 'requirement';
GO
CREATE VIEW Decision AS SELECT Id, ProjectId, Title, Detail, Source, DecidedOn FROM Record WHERE Kind = 'decision';
GO
CREATE VIEW Task AS SELECT Id, ProjectId, Title, Status, Source, PlannerTaskId FROM Record WHERE Kind = 'task';
GO
CREATE VIEW Risk AS SELECT Id, ProjectId, Title, Severity, Source FROM Record WHERE Kind = 'risk';
GO
CREATE VIEW Lesson AS SELECT Id, ProjectId AS FromProjectId, Title, Detail, Product, Phase, IssueType, ApprovedBy, Status, Source FROM Record WHERE Kind = 'lesson';
GO
