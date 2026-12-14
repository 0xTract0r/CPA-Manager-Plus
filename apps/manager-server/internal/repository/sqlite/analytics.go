package sqlite

import "database/sql"

// 汇总只保存可重算的派生数据。触发器与写入在同一事务中失效，覆盖导入、原地回补和删除。
// 只缓存不超过 48 小时的完整时间段，按起点索引限制每次写入的检查范围。
func ensureAnalyticsBlocks(db *sql.DB) error {
	const dropOld = "delete from usage_analytics_blocks where start_ms > old.timestamp_ms - 172800000 and start_ms <= old.timestamp_ms and end_ms > old.timestamp_ms;"
	const dropNew = "delete from usage_analytics_blocks where start_ms > new.timestamp_ms - 172800000 and start_ms <= new.timestamp_ms and end_ms > new.timestamp_ms;"
	for _, stmt := range []string{
		`create table if not exists usage_analytics_blocks (
			id integer primary key autoincrement,
			start_ms integer not null,
			end_ms integer not null,
			kind text not null,
			data blob,
			unique(start_ms,end_ms,kind)
		)`,
		`create trigger if not exists usage_analytics_insert after insert on usage_events begin ` + dropNew + ` end`,
		`create trigger if not exists usage_analytics_delete after delete on usage_events begin ` + dropOld + ` end`,
		`create trigger if not exists usage_analytics_update after update on usage_events begin ` + dropOld + dropNew + ` end`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			return err
		}
	}
	return nil
}
