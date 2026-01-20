import express from 'express';
import pool from './db.js';
import cron from 'node-cron';

const router = express.Router();

function deg2rad(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Returns distance in meters between two lat/lon points.
 */
function getDistanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Earth radius in meters
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(deg2rad(lat1)) *
      Math.cos(deg2rad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// axis-aligned bounding box containment helper (approximate)
function isInsideBox(coordsLat, coordsLon, roomLat, roomLon, roomRadiusMeters) {
  if (typeof coordsLat !== 'number' || typeof coordsLon !== 'number' || roomLat == null || roomLon == null || roomRadiusMeters == null) return false;
  const metersPerDegLat = 111320; // ~ meters per degree latitude
  const deltaLat = Number(roomRadiusMeters) / metersPerDegLat;
  const latRad = deg2rad(Number(roomLat));
  const metersPerDegLon = metersPerDegLat * Math.cos(latRad) || 1e-6;
  const deltaLon = Number(roomRadiusMeters) / metersPerDegLon;

  const minLat = Number(roomLat) - deltaLat;
  const maxLat = Number(roomLat) + deltaLat;
  const minLon = Number(roomLon) - deltaLon;
  const maxLon = Number(roomLon) + deltaLon;

  return coordsLat >= minLat && coordsLat <= maxLat && coordsLon >= minLon && coordsLon <= maxLon;
}

// Helper: ensure we have 'YYYY-MM-DD' string from a DB date
function toDateYMD(d) {
  if (!d) return null;
  if (typeof d === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    const dt = new Date(d);
    if (!isNaN(dt.getTime())) {
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    }
    return null;
  }
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return null;
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

// Helper: generate attendance records for a 7-day window
export async function generateAttendanceWeek(start_date, end_date) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const defaultStart = new Date(today);
  const defaultEnd = new Date(today);
  defaultEnd.setDate(defaultEnd.getDate() + 6);

  const parseDate = (str, fallback) => {
    if (!str) return new Date(fallback);
    const d = new Date(str);
    if (isNaN(d.getTime())) return new Date(fallback);
    d.setHours(0, 0, 0, 0);
    return d;
  };

  const rangeStart = parseDate(start_date, defaultStart);
  const rangeEnd = parseDate(end_date, defaultEnd);

  if (rangeEnd < rangeStart) {
    const err = new Error("end_date must be >= start_date");
    err.code = "BAD_RANGE";
    throw err;
  }

  const [rows] = await pool.query(`
    SELECT
      cs.schedule_id,
      cs.room_id,
      r.floor_id AS room_floor_id,
      cs.day_of_week,
      so.user_id      AS teacher_id,
      sem.start_date,
      sem.end_date
    FROM tbl_class_schedules cs
    JOIN tbl_subject_offerings so ON cs.offering_id = so.offering_id
    JOIN tbl_semesters sem        ON so.semester_id = sem.semester_id
    JOIN tbl_rooms r ON cs.room_id = r.room_id
  `);

  const dayMap = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6,
  };

  const formatDate = (d) => {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  let totalInserted = 0;

  for (const row of rows) {
    const {
      schedule_id,
      room_id,
      room_floor_id,
      day_of_week,
      teacher_id,
      start_date: semStartStr,
      end_date: semEndStr,
    } = row;

    const targetDow = dayMap[day_of_week];
    if (targetDow === undefined) continue;

    const semStart = new Date(semStartStr);
    const semEnd = new Date(semEndStr);
    semStart.setHours(0, 0, 0, 0);
    semEnd.setHours(0, 0, 0, 0);

    const effStart = new Date(Math.max(rangeStart.getTime(), semStart.getTime()));
    const effEnd = new Date(Math.min(rangeEnd.getTime(), semEnd.getTime()));

    if (effEnd < effStart) continue;

    for (let d = new Date(effStart); d <= effEnd; d.setDate(d.getDate() + 1)) {
      if (d.getDay() !== targetDow) continue;

      const dateStr = formatDate(d);

      const [result] = await pool.query(
        `
        INSERT INTO tbl_attendance_records (
          user_id,
          schedule_id,
          room_id,
          floor_id,
          date,
          flag_in_id,
          flag_check_id,
          flag_out_id
        )
        SELECT ?, ?, ?, ?, ?, 1, 1, 1
        FROM DUAL
        WHERE NOT EXISTS (
          SELECT 1
          FROM tbl_attendance_records
          WHERE user_id = ?
            AND schedule_id = ?
            AND date = ?
        )
      `,
        [
          teacher_id,
          schedule_id,
          room_id,
          room_floor_id,
          dateStr,
          teacher_id,
          schedule_id,
          dateStr,
        ]
      );

      totalInserted += result.affectedRows || 0;
    }
  }

  return {
    inserted: totalInserted,
    rangeStart: rangeStart.toISOString().slice(0, 10),
    rangeEnd: rangeEnd.toISOString().slice(0, 10),
  };
}

// LIST attendance records with optional filters
router.get('/attendance', async (req, res) => {
  try {
    const { date, status, teacher_id } = req.query;

    let sql = `
      SELECT
        ar.attendance_id,
        ar.user_id,
        ar.schedule_id,
        ar.room_id,
        ar.floor_id,
        DATE_FORMAT(ar.date, '%Y-%m-%d') AS date,
        ar.time_in,
        ar.altitude_in,
        ar.latitude_in,
        ar.longitude_in,
        ar.flag_in_id,
        ar.time_check,
        ar.altitude_check,
        ar.latitude_check,
        ar.longitude_check,
        ar.flag_check_id,
        ar.time_out,
        ar.altitude_out,
        ar.latitude_out,
        ar.longitude_out,
        ar.flag_out_id,
        u.first_name,
        u.last_name,
        cs.start_time,
        cs.end_time,
        r.room_name,
        s.subject_code,
        s.subject_name,
        sec.section_name,
        ft.flag_name AS status_name,
        f.floor_name AS attendance_floor_name

      FROM tbl_attendance_records ar
      JOIN tbl_users u              ON ar.user_id = u.user_id
      JOIN tbl_class_schedules cs   ON ar.schedule_id = cs.schedule_id
      JOIN tbl_rooms r              ON ar.room_id = r.room_id
      LEFT JOIN tbl_floors f        ON ar.floor_id = f.floor_id
      JOIN tbl_subject_offerings so ON cs.offering_id = so.offering_id
      JOIN tbl_subject s            ON so.subject_id = s.subject_id
      JOIN tbl_sections sec         ON so.section_id = sec.section_id
      JOIN tbl_flag_types ft        ON ar.flag_in_id = ft.flag_id
    `;

    const where = [];
    const params = [];

    if (date) {
      where.push('ar.date = ?');
      params.push(date);
    }

    if (status) {
      where.push('ft.flag_name = ?');
      params.push(status);
    }

    if (teacher_id) {
      where.push('ar.user_id = ?');
      params.push(teacher_id);
    }

    if (where.length) {
      sql += ' WHERE ' + where.join(' AND ');
    }

    sql += ' ORDER BY ar.date DESC, cs.start_time, u.last_name, u.first_name';

    const [rows] = await pool.query(sql, params);
    res.json(rows);
  } catch (err) {
    console.error('Error fetching attendance:', err);
    res.status(500).json({ error: 'Failed to fetch attendance' });
  }
});

// new: return floors list
router.get('/floors', async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT floor_id, building_id, floor_name, baseline_altitude, floor_meter_vertical FROM tbl_floors`);
    res.json(rows);
  } catch (err) {
    console.error('Error fetching floors:', err);
    res.status(500).json({ error: 'Failed to fetch floors' });
  }
});

// POST /api/attendance/generate-week
router.post('/attendance/generate-week', async (req, res) => {
  try {
    const { start_date, end_date } = req.body || {};

    const result = await generateAttendanceWeek(start_date, end_date);

    res.json({
      ok: true,
      message: "Weekly attendance generation complete.",
      inserted: result.inserted,
      rangeStart: result.rangeStart,
      rangeEnd: result.rangeEnd,
    });
  } catch (err) {
    console.error('Error generating weekly attendance:', err);
    if (err.code === 'BAD_RANGE') {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: 'Failed to generate weekly attendance' });
  }
});

// =============================================================================
//  CHECK IN API
// =============================================================================
router.post('/attendance/check-in', async (req, res) => {
  try {
    const { schedule_id, user_id, date, latitude, longitude, accuracy, altitude, altitudeAccuracy, qr_token } = req.body;
    const ACCURACY_THRESHOLD_METERS = 30;
    const ALTITUDE_ACCURACY_THRESHOLD_METERS = 15;
    const DEFAULT_VERTICAL_TOLERANCE_METERS = 1.5;
    if (!schedule_id || !user_id || !date) return res.status(400).json({ ok: false, error: 'missing_fields' });

    // UPDATED SELECT: JOIN with tbl_floors to get the baseline_altitude
    const [rows] = await pool.query(
      `SELECT ar.attendance_id, ar.date, cs.start_time, cs.end_time, 
              r.latitude AS room_lat, r.longitude AS room_lon, r.radius AS room_radius, 
              r.floor_id AS room_floor_id, r.building_id AS room_building_id, 
              r.qr_token, r.qr_token_active, ar.flag_in_id,
              f.baseline_altitude AS room_baseline_altitude
       FROM tbl_attendance_records ar
       JOIN tbl_class_schedules cs ON ar.schedule_id = cs.schedule_id
       JOIN tbl_rooms r            ON ar.room_id = r.room_id
       LEFT JOIN tbl_floors f      ON r.floor_id = f.floor_id -- <--- Added JOIN
       WHERE ar.schedule_id = ? AND ar.user_id = ? AND ar.date = ? LIMIT 1`,
      [schedule_id, user_id, date]
    );

    if (!rows.length) return res.status(404).json({ ok: false, error: 'attendance_record_not_found' });
    const row = rows[0];

    const [sh, sm, ss] = (row.start_time || '00:00:00').split(':').map(Number);
    const [eh, em, es] = (row.end_time || '00:00:00').split(':').map(Number);
    const [y, m, d] = (toDateYMD(row.date) || toDateYMD(date)).split('-').map(Number);
    const classStart = new Date(y, m - 1, d, sh, sm, ss);
    const classEnd = new Date(y, m - 1, d, eh, em, es);
    const now = new Date();

    // 1. Check QR Validity
    const isQrValid = qr_token && row.qr_token && qr_token === row.qr_token && row.qr_token_active === 1;

    // 2. Horizontal GPS Check (STRICT)
    if (typeof latitude !== 'number' || typeof longitude !== 'number') return res.status(400).json({ ok: false, error: 'missing_coordinates' });
    
    const distanceMeters = getDistanceMeters(latitude, longitude, row.room_lat, row.room_lon);
    const inBox = isInsideBox(latitude, longitude, row.room_lat, row.room_lon, Number(row.room_radius || 0));
    
    if (!inBox) return res.status(400).json({ ok: false, error: 'out_of_range', in_box: false, distanceMeters, room_radius: Number(row.room_radius || 0) });
    if (typeof accuracy === 'number' && accuracy > ACCURACY_THRESHOLD_METERS) return res.status(400).json({ ok: false, error: 'low_accuracy', accuracy, threshold: ACCURACY_THRESHOLD_METERS });

    // 3. Vertical / Altitude Check
    // -- If QR is Valid: We USE the floor's baseline altitude (Override)
    // -- If QR is Invalid: We USE the phone's altitude (and check for errors)
    let finalAltitude = altitude; 

    if (isQrValid) {
        // QR Valid: Override altitude with the floor's database altitude
        if (row.room_baseline_altitude != null) {
            finalAltitude = Number(row.room_baseline_altitude);
        }
    } else {
        // QR Invalid: Strict Checks
        if (typeof altitude !== 'number') return res.status(400).json({ ok: false, error: 'missing_altitude', message: 'Device did not provide altitude' });
        if (typeof altitudeAccuracy !== 'number' || altitudeAccuracy > ALTITUDE_ACCURACY_THRESHOLD_METERS) return res.status(400).json({ ok: false, error: 'altitude_too_poor', message: 'Altitude accuracy is insufficient', altitudeAccuracy: altitudeAccuracy ?? null });
        
        let detectedFloorId = null;
        let detectedFloorBaseline = null;
        let detectedFloorVertical = null;
        
        const [floors] = await pool.query(`SELECT floor_id, baseline_altitude, floor_meter_vertical FROM tbl_floors WHERE building_id = ?`, [row.room_building_id]);
        if (floors && floors.length) {
            let best = null;
            for (const f of floors) {
                if (f.baseline_altitude == null) continue;
                const diff = Math.abs(Number(f.baseline_altitude) - Number(altitude));
                if (!best || diff < best.diff) best = { diff, floor: f };
            }
            if (best) {
                detectedFloorId = best.floor.floor_id;
                detectedFloorBaseline = Number(best.floor.baseline_altitude);
                detectedFloorVertical = best.floor.floor_meter_vertical == null ? null : Number(best.floor.floor_meter_vertical);
            }
        }

        if (detectedFloorId == null) return res.status(400).json({ ok: false, error: 'no_floor_match', message: 'No floor baseline available' });
        
        const tolerance = detectedFloorVertical != null ? detectedFloorVertical / 2 : DEFAULT_VERTICAL_TOLERANCE_METERS;
        const diff = Math.abs(Number(altitude) - Number(detectedFloorBaseline));
        
        if (diff > tolerance || Number(detectedFloorId) !== Number(row.room_floor_id)) {
             return res.status(400).json({ ok: false, error: 'wrong_floor', message: 'Device altitude indicates a different floor', diff, tolerance });
        }
    }

    // 4. Time Logic
    const inPresentWindowEnd = new Date(classStart.getTime() + 15 * 60000);
    let flagIn = 5; 
    if (now >= classStart && now <= inPresentWindowEnd) flagIn = 2; 
    if (now < classStart) return res.status(400).json({ ok: false, error: 'too_early', allow_at: classStart.toISOString() });
    if (now > classEnd) return res.status(400).json({ ok: false, error: 'class_ended' });

    // 5. Update Database (Using finalAltitude)
    await pool.query(
      `UPDATE tbl_attendance_records 
       SET time_in = NOW(), altitude_in = ?, latitude_in = ?, longitude_in = ?, flag_in_id = ? 
       WHERE attendance_id = ?`, 
      [finalAltitude, latitude, longitude, flagIn, row.attendance_id]
    );

    const [updated] = await pool.query(`SELECT * FROM tbl_attendance_records WHERE attendance_id = ? LIMIT 1`, [row.attendance_id]);
    res.json({ ok: true, message: flagIn === 2 ? 'checked_in_present' : 'checked_in_late', attendance: updated[0] });

  } catch (err) {
    console.error('check-in error:', err);
    res.status(500).json({ ok: false, error: 'server_error' });
  }
});

// =============================================================================
//  MID CHECK API
// =============================================================================
router.post('/attendance/mid-check', async (req, res) => {
  try {
    const { schedule_id, user_id, date, latitude, longitude, accuracy, altitude, altitudeAccuracy, qr_token } = req.body;
    const ACCURACY_THRESHOLD_METERS = 30;
    const ALTITUDE_ACCURACY_THRESHOLD_METERS = 15;
    const DEFAULT_VERTICAL_TOLERANCE_METERS = 1.5;
    if (!schedule_id || !user_id || !date) return res.status(400).json({ ok: false, error: 'missing_fields' });

    // UPDATED SELECT: JOIN with tbl_floors
    const [rows] = await pool.query(
      `SELECT ar.attendance_id, ar.date, cs.start_time, cs.end_time, 
              r.latitude AS room_lat, r.longitude AS room_lon, r.radius AS room_radius, 
              r.floor_id AS room_floor_id, r.building_id AS room_building_id, 
              r.qr_token, r.qr_token_active, ar.flag_in_id, ar.flag_check_id,
              f.baseline_altitude AS room_baseline_altitude
       FROM tbl_attendance_records ar 
       JOIN tbl_class_schedules cs ON ar.schedule_id = cs.schedule_id 
       JOIN tbl_rooms r ON ar.room_id = r.room_id 
       LEFT JOIN tbl_floors f ON r.floor_id = f.floor_id -- <--- Added JOIN
       WHERE ar.schedule_id = ? AND ar.user_id = ? AND ar.date = ? LIMIT 1`, 
      [schedule_id, user_id, date]
    );
    if (!rows.length) return res.status(404).json({ ok: false, error: 'attendance_record_not_found' });
    const row = rows[0];

    const [sh, sm, ss] = (row.start_time || '00:00:00').split(':').map(Number);
    const [eh, em, es] = (row.end_time || '00:00:00').split(':').map(Number);
    const [y, m, d] = (toDateYMD(row.date) || toDateYMD(date)).split('-').map(Number);
    const classStart = new Date(y, m - 1, d, sh, sm, ss);
    const classEnd = new Date(y, m - 1, d, eh, em, es);
    const now = new Date();
    const classDuration = classEnd.getTime() - classStart.getTime();
    const center = new Date(classStart.getTime() + classDuration / 2);
    const midStart = new Date(center.getTime() - 10 * 60000);
    const midEnd = new Date(center.getTime() + 10 * 60000);

    const isQrValid = qr_token && row.qr_token && qr_token === row.qr_token && row.qr_token_active === 1;

    if (typeof latitude !== 'number' || typeof longitude !== 'number') return res.status(400).json({ ok: false, error: 'missing_coordinates' });
    const inBox = isInsideBox(latitude, longitude, row.room_lat, row.room_lon, Number(row.room_radius || 0));
    if (!inBox) return res.status(400).json({ ok: false, error: 'out_of_range' });
    if (typeof accuracy === 'number' && accuracy > ACCURACY_THRESHOLD_METERS) return res.status(400).json({ ok: false, error: 'low_accuracy' });

    if (now < midStart) return res.status(400).json({ ok: false, error: 'too_early', allow_at: midStart.toISOString() });
    if (now > classEnd) return res.status(400).json({ ok: false, error: 'class_ended' });

    // Vertical Check Logic
    let finalAltitude = altitude;
    if (isQrValid) {
        if (row.room_baseline_altitude != null) finalAltitude = Number(row.room_baseline_altitude);
    } else {
        if (typeof altitude !== 'number') return res.status(400).json({ ok: false, error: 'missing_altitude' });
        if (typeof altitudeAccuracy !== 'number' || altitudeAccuracy > ALTITUDE_ACCURACY_THRESHOLD_METERS) return res.status(400).json({ ok: false, error: 'altitude_too_poor' });
        
        let detectedFloorId = null;
        let detectedFloorBaseline = null;
        let detectedFloorVertical = null;
        const [floors] = await pool.query(`SELECT floor_id, baseline_altitude, floor_meter_vertical FROM tbl_floors WHERE building_id = ?`, [row.room_building_id]);
        if (floors && floors.length) {
            let best = null;
            for (const f of floors) {
                if (f.baseline_altitude == null) continue;
                const diff = Math.abs(Number(f.baseline_altitude) - Number(altitude));
                if (!best || diff < best.diff) best = { diff, floor: f };
            }
            if (best) {
                detectedFloorId = best.floor.floor_id;
                detectedFloorBaseline = Number(best.floor.baseline_altitude);
                detectedFloorVertical = best.floor.floor_meter_vertical == null ? null : Number(best.floor.floor_meter_vertical);
            }
        }
        
        if (detectedFloorId == null) return res.status(400).json({ ok: false, error: 'no_floor_match' });
        const tolerance = detectedFloorVertical != null ? detectedFloorVertical / 2 : DEFAULT_VERTICAL_TOLERANCE_METERS;
        const diff = Math.abs(Number(altitude) - Number(detectedFloorBaseline));
        if (diff > tolerance || Number(detectedFloorId) !== Number(row.room_floor_id)) return res.status(400).json({ ok: false, error: 'wrong_floor' });
    }

    const inPresentWindowEnd = new Date(classStart.getTime() + 15 * 60000);
    if ((row.flag_in_id === 1 || row.flag_in_id == null) && now > inPresentWindowEnd) {
      await pool.query(`UPDATE tbl_attendance_records SET flag_in_id = 5 WHERE attendance_id = ?`, [row.attendance_id]);
    }
    const flagCheck = now >= midStart && now <= midEnd ? 2 : 5;
    await pool.query(`UPDATE tbl_attendance_records SET time_check = NOW(), altitude_check = ?, latitude_check = ?, longitude_check = ?, flag_check_id = ? WHERE attendance_id = ?`, [finalAltitude, latitude, longitude, flagCheck, row.attendance_id]);
    const [updated] = await pool.query(`SELECT * FROM tbl_attendance_records WHERE attendance_id = ? LIMIT 1`, [row.attendance_id]);
    res.json({ ok: true, message: flagCheck === 2 ? 'mid_check_present' : 'mid_check_late', attendance: updated[0] });
  } catch (err) { console.error('mid-check error:', err); res.status(500).json({ ok: false, error: 'server_error' }); }
});

// =============================================================================
//  CHECK OUT API
// =============================================================================
router.post('/attendance/check-out', async (req, res) => {
  try {
    const { schedule_id, user_id, date, latitude, longitude, accuracy, altitude, altitudeAccuracy, qr_token } = req.body;
    const ACCURACY_THRESHOLD_METERS = 30;
    const ALTITUDE_ACCURACY_THRESHOLD_METERS = 15;
    const DEFAULT_VERTICAL_TOLERANCE_METERS = 1.5;
    if (!schedule_id || !user_id || !date) return res.status(400).json({ ok: false, error: 'missing_fields' });

    // UPDATED SELECT: JOIN with tbl_floors
    const [rows] = await pool.query(
      `SELECT ar.attendance_id, ar.date, cs.start_time, cs.end_time, 
              r.latitude AS room_lat, r.longitude AS room_lon, r.radius AS room_radius, 
              r.floor_id AS room_floor_id, r.building_id AS room_building_id, 
              r.qr_token, r.qr_token_active, ar.flag_in_id, ar.flag_check_id, ar.flag_out_id,
              f.baseline_altitude AS room_baseline_altitude
       FROM tbl_attendance_records ar 
       JOIN tbl_class_schedules cs ON ar.schedule_id = cs.schedule_id 
       JOIN tbl_rooms r ON ar.room_id = r.room_id 
       LEFT JOIN tbl_floors f ON r.floor_id = f.floor_id -- <--- Added JOIN
       WHERE ar.schedule_id = ? AND ar.user_id = ? AND ar.date = ? LIMIT 1`, 
      [schedule_id, user_id, date]
    );
    if (!rows.length) return res.status(404).json({ ok: false, error: 'attendance_record_not_found' });
    const row = rows[0];

    const [sh, sm, ss] = (row.start_time || '00:00:00').split(':').map(Number);
    const [eh, em, es] = (row.end_time || '00:00:00').split(':').map(Number);
    const [y, m, d] = (toDateYMD(row.date) || toDateYMD(date)).split('-').map(Number);
    const classStart = new Date(y, m - 1, d, sh, sm, ss);
    const classEnd = new Date(y, m - 1, d, eh, em, es);
    const now = new Date();
    const outStart = new Date(classEnd.getTime() - 15 * 60000);

    const isQrValid = qr_token && row.qr_token && qr_token === row.qr_token && row.qr_token_active === 1;

    if (typeof latitude !== 'number' || typeof longitude !== 'number') return res.status(400).json({ ok: false, error: 'missing_coordinates' });
    const inBox = isInsideBox(latitude, longitude, row.room_lat, row.room_lon, Number(row.room_radius || 0));
    if (!inBox) return res.status(400).json({ ok: false, error: 'out_of_range' });
    if (typeof accuracy === 'number' && accuracy > ACCURACY_THRESHOLD_METERS) return res.status(400).json({ ok: false, error: 'low_accuracy' });

    if (now < outStart) return res.status(400).json({ ok: false, error: 'too_early', allow_at: outStart.toISOString() });
    if (now > classEnd) return res.status(400).json({ ok: false, error: 'class_ended' });

    // Vertical Check Logic
    let finalAltitude = altitude;
    if (isQrValid) {
        if (row.room_baseline_altitude != null) finalAltitude = Number(row.room_baseline_altitude);
    } else {
        if (typeof altitude !== 'number') return res.status(400).json({ ok: false, error: 'missing_altitude' });
        if (typeof altitudeAccuracy !== 'number' || altitudeAccuracy > ALTITUDE_ACCURACY_THRESHOLD_METERS) return res.status(400).json({ ok: false, error: 'altitude_too_poor' });
        
        let detectedFloorId = null;
        let detectedFloorBaseline = null;
        let detectedFloorVertical = null;
        const [floors] = await pool.query(`SELECT floor_id, baseline_altitude, floor_meter_vertical FROM tbl_floors WHERE building_id = ?`, [row.room_building_id]);
        if (floors && floors.length) {
            let best = null;
            for (const f of floors) {
                if (f.baseline_altitude == null) continue;
                const diff = Math.abs(Number(f.baseline_altitude) - Number(altitude));
                if (!best || diff < best.diff) best = { diff, floor: f };
            }
            if (best) {
                detectedFloorId = best.floor.floor_id;
                detectedFloorBaseline = Number(best.floor.baseline_altitude);
                detectedFloorVertical = best.floor.floor_meter_vertical == null ? null : Number(best.floor.floor_meter_vertical);
            }
        }
        
        if (detectedFloorId == null) return res.status(400).json({ ok: false, error: 'no_floor_match' });
        const tolerance = detectedFloorVertical != null ? detectedFloorVertical / 2 : DEFAULT_VERTICAL_TOLERANCE_METERS;
        const diff = Math.abs(Number(altitude) - Number(detectedFloorBaseline));
        if (diff > tolerance || Number(detectedFloorId) !== Number(row.room_floor_id)) return res.status(400).json({ ok: false, error: 'wrong_floor' });
    }

    const inPresentWindowEnd = new Date(classStart.getTime() + 15 * 60000);
    const midWindowEnd = new Date(classStart.getTime() + (classEnd.getTime() - classStart.getTime()) / 2 + 10 * 60000);
    if ((row.flag_in_id === 1 || row.flag_in_id == null) && now > inPresentWindowEnd) await pool.query(`UPDATE tbl_attendance_records SET flag_in_id = 5 WHERE attendance_id = ?`, [row.attendance_id]);
    if ((row.flag_check_id === 1 || row.flag_check_id == null) && now > midWindowEnd) await pool.query(`UPDATE tbl_attendance_records SET flag_check_id = 5 WHERE attendance_id = ?`, [row.attendance_id]);

    await pool.query(`UPDATE tbl_attendance_records SET time_out = NOW(), altitude_out = ?, latitude_out = ?, longitude_out = ?, flag_out_id = 2 WHERE attendance_id = ?`, [finalAltitude, latitude, longitude, row.attendance_id]);
    const [updated] = await pool.query(`SELECT * FROM tbl_attendance_records WHERE attendance_id = ? LIMIT 1`, [row.attendance_id]);
    res.json({ ok: true, message: 'checked_out', attendance: updated[0] });
  } catch (err) { console.error('check-out error:', err); res.status(500).json({ ok: false, error: 'server_error' }); }
});

cron.schedule("*/1 * * * *", async () => {
  try {
    const [rows] = await pool.query(`SELECT ar.attendance_id FROM tbl_attendance_records ar JOIN tbl_class_schedules cs ON ar.schedule_id = cs.schedule_id WHERE (ar.flag_in_id = 1 OR ar.flag_check_id = 1 OR ar.flag_out_id = 1) AND TIMESTAMP(ar.date, cs.end_time) < DATE_SUB(NOW(), INTERVAL 1 MINUTE)`);
    if (!rows.length) return;
    const ids = rows.map(r => r.attendance_id);
    await pool.query(`UPDATE tbl_attendance_records SET flag_in_id = CASE WHEN flag_in_id = 1 THEN 3 ELSE flag_in_id END, flag_check_id = CASE WHEN flag_check_id = 1 THEN 3 ELSE flag_check_id END, flag_out_id = CASE WHEN flag_out_id = 1 THEN 3 ELSE flag_out_id END WHERE attendance_id IN (?)`, [ids]);
  } catch (err) { console.error('[CRON] Error:', err); }
});

export default router;