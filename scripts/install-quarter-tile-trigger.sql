IF OBJECT_ID('dbo.LMS_TileRefreshOutbox', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.LMS_TileRefreshOutbox
  (
    Id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    BuildingHash VARBINARY(32) NOT NULL,
    MinX FLOAT NOT NULL,
    MinY FLOAT NOT NULL,
    MaxX FLOAT NOT NULL,
    MaxY FLOAT NOT NULL,
    OldStatus NVARCHAR(64) NULL,
    NewStatus NVARCHAR(64) NULL,
    ChangedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_LMS_TileRefreshOutbox_ChangedAtUtc DEFAULT SYSUTCDATETIME(),
    AttemptCount INT NOT NULL
      CONSTRAINT DF_LMS_TileRefreshOutbox_AttemptCount DEFAULT 0,
    ProcessedAtUtc DATETIME2 NULL,
    LastError NVARCHAR(4000) NULL,
    CONSTRAINT UQ_LMS_TileRefreshOutbox_BuildingHash UNIQUE(BuildingHash)
  );
END;
GO

IF OBJECT_ID('dbo.TR_Estate_Quarters_Status_TileRefresh', 'TR') IS NOT NULL
  DROP TRIGGER dbo.TR_Estate_Quarters_Status_TileRefresh;
GO

CREATE TRIGGER dbo.TR_Estate_Quarters_Status_TileRefresh
ON dbo.Estate_Quarters
AFTER UPDATE
AS
BEGIN
  SET NOCOUNT ON;

  IF NOT UPDATE(STATUS1)
    RETURN;

  WITH ChangedRows AS
  (
    SELECT
      COALESCE(i.Shape, d.Shape) AS Shape,
      NULLIF(LTRIM(RTRIM(CAST(d.STATUS1 AS NVARCHAR(64)))), '') AS OldStatus,
      NULLIF(LTRIM(RTRIM(CAST(i.STATUS1 AS NVARCHAR(64)))), '') AS NewStatus
    FROM inserted i
    FULL JOIN deleted d
      ON i.OBJECTID = d.OBJECTID
    WHERE i.Shape IS NOT NULL
      AND (
        d.STATUS1 IS NULL
        OR i.STATUS1 IS NULL
        OR UPPER(LTRIM(RTRIM(CAST(i.STATUS1 AS NVARCHAR(64)))))
           <> UPPER(LTRIM(RTRIM(CAST(d.STATUS1 AS NVARCHAR(64)))))
      )
  ),
  WithEnvelope AS
  (
    SELECT
      Shape,
      OldStatus,
      NewStatus,
      Shape.STEnvelope() AS Envelope
    FROM ChangedRows
  )
  MERGE dbo.LMS_TileRefreshOutbox AS target
  USING
  (
    SELECT
      HASHBYTES('SHA2_256', CONVERT(VARBINARY(MAX), Shape)) AS BuildingHash,
      Envelope.STPointN(1).STX AS MinX,
      Envelope.STPointN(1).STY AS MinY,
      Envelope.STPointN(3).STX AS MaxX,
      Envelope.STPointN(3).STY AS MaxY,
      MIN(OldStatus) AS OldStatus,
      MIN(NewStatus) AS NewStatus
    FROM WithEnvelope
    GROUP BY
      HASHBYTES('SHA2_256', CONVERT(VARBINARY(MAX), Shape)),
      Envelope.STPointN(1).STX,
      Envelope.STPointN(1).STY,
      Envelope.STPointN(3).STX,
      Envelope.STPointN(3).STY
  ) AS source
  ON target.BuildingHash = source.BuildingHash
  WHEN MATCHED THEN UPDATE SET
    target.MinX = source.MinX,
    target.MinY = source.MinY,
    target.MaxX = source.MaxX,
    target.MaxY = source.MaxY,
    target.OldStatus = source.OldStatus,
    target.NewStatus = source.NewStatus,
    target.ChangedAtUtc = SYSUTCDATETIME(),
    target.ProcessedAtUtc = NULL,
    target.LastError = NULL
  WHEN NOT MATCHED THEN INSERT
  (
    BuildingHash,
    MinX,
    MinY,
    MaxX,
    MaxY,
    OldStatus,
    NewStatus,
    ChangedAtUtc
  )
  VALUES
  (
    source.BuildingHash,
    source.MinX,
    source.MinY,
    source.MaxX,
    source.MaxY,
    source.OldStatus,
    source.NewStatus,
    SYSUTCDATETIME()
  );
END;
GO
