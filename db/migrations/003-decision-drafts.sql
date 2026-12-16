-- Feature 3, decision capture: drafts are either a kickoff (KO-nnn) or decisions captured from a channel (DC-nnn).
ALTER TABLE KickoffDraft ADD Purpose nvarchar(16) NOT NULL CONSTRAINT DF_KickoffDraft_Purpose DEFAULT 'kickoff'
  CONSTRAINT CK_KickoffDraft_Purpose CHECK (Purpose IN ('kickoff', 'decisions'));
GO
