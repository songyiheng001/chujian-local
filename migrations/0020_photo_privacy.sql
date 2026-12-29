ALTER TABLE photo_v2_projects ADD COLUMN media_removal TEXT CHECK(media_removal IN ('pending','done'));
CREATE INDEX photo_asset_storage ON photo_v2_assets(storage_key);
CREATE TRIGGER block_removed_photo_insert BEFORE INSERT ON photo_v2_assets
WHEN EXISTS (SELECT 1 FROM photo_v2_projects WHERE id=NEW.project_id AND media_removal IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'photo_removed'); END;

-- 删除与视频提交并发时，不允许从已经封存的源照片创建新视频。
CREATE TRIGGER video_source_available BEFORE INSERT ON video_tasks
WHEN EXISTS (SELECT 1 FROM set_jobs WHERE id=NEW.source_set_job_id AND media_removal IS NOT NULL)
 OR EXISTS (SELECT 1 FROM photo_v2_assets a JOIN photo_v2_projects p ON a.project_id=p.id
 WHERE a.id=NEW.source_asset_id AND p.media_removal IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'photo_removed'); END;
