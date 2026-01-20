<?php
// server-php/scripts/update-missed-attendance.php

// This script is meant to be run from the command line by a cron job.
// It should be run frequently, for example, every minute.
// Example cron job: */1 * * * * /usr/bin/php /path/to/your/project/server-php/scripts/update-missed-attendance.php

require_once __DIR__ . '/../config/database.php';

echo "[CRON] Checking for missed attendance records at " . date('Y-m-d H:i:s') . "\n";

try {
    $sql = "
        SELECT ar.attendance_id 
        FROM tbl_attendance_records ar 
        JOIN tbl_class_schedules cs ON ar.schedule_id = cs.schedule_id 
        WHERE (ar.flag_in_id = 1 OR ar.flag_check_id = 1 OR ar.flag_out_id = 1) 
          AND TIMESTAMP(ar.date, cs.end_time) < DATE_SUB(NOW(), INTERVAL 1 MINUTE)
    ";

    $result = $mysqli->query($sql);
    if (!$result || $result->num_rows === 0) {
        echo "[CRON] No records to update.\n";
        exit;
    }

    $ids = [];
    while ($row = $result->fetch_assoc()) {
        $ids[] = $row['attendance_id'];
    }

    if (empty($ids)) {
        echo "[CRON] No IDs found to update.\n";
        exit;
    }
    
    $id_list = implode(',', $ids);

    $update_sql = "
        UPDATE tbl_attendance_records 
        SET 
            flag_in_id = CASE WHEN flag_in_id = 1 THEN 3 ELSE flag_in_id END, 
            flag_check_id = CASE WHEN flag_check_id = 1 THEN 3 ELSE flag_check_id END, 
            flag_out_id = CASE WHEN flag_out_id = 1 THEN 3 ELSE flag_out_id END 
        WHERE attendance_id IN ($id_list)
    ";

    $update_result = $mysqli->query($update_sql);

    if ($update_result) {
        echo "[CRON] Successfully updated " . $mysqli->affected_rows . " records.\n";
    } else {
        echo "[CRON] Error updating records: " . $mysqli->error . "\n";
    }

} catch (Exception $e) {
    echo "[CRON] An exception occurred: " . $e->getMessage() . "\n";
}

