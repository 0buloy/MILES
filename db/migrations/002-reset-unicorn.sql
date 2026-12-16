-- Project Unicorn now starts empty: its records come from the kickoff demo (feature 2).
-- Removes the records the first seed gave it. Does nothing on a database seeded after this change.
IF NOT EXISTS (SELECT 1 FROM KickoffDraft WHERE ProjectId = N'UNI')
BEGIN
  DELETE FROM Link
  WHERE FromId IN (N'REQ-UNI-01', N'REQ-UNI-02', N'TSK-UNI-01', N'TSK-UNI-02', N'RSK-UNI-01')
     OR ToId   IN (N'REQ-UNI-01', N'REQ-UNI-02', N'TSK-UNI-01', N'TSK-UNI-02', N'RSK-UNI-01');
  DELETE FROM ChangeRequest WHERE ProjectId = N'UNI';
  DELETE FROM Record WHERE Id IN (N'REQ-UNI-01', N'REQ-UNI-02', N'TSK-UNI-01', N'TSK-UNI-02', N'RSK-UNI-01');
END
