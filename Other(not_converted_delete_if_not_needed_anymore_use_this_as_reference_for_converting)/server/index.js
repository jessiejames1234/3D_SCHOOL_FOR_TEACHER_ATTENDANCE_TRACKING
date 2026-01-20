// index.js
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';   // ✅ Required!
import pool from './db.js';
import locationsRouter from './locationsRoutes.js'; // ⬅️ NEW
import dashboardRouter from './dashboardRoutes.js';
import cron from 'node-cron';
import attendanceRouter, { generateAttendanceWeek } from './attendanceRoutes.js';

// Ensure Node uses the school's local timezone to avoid Date() timezone surprises in comparisons
process.env.TZ = process.env.TZ || 'Asia/Manila';

function deg2rad(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Returns distance in meters between two lat/lon points.
 */
function getDistanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Earth radius in meters
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon1 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(deg2rad(lat1)) *
      Math.cos(deg2rad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// NEW: axis-aligned bounding box containment helper (approximate)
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

// Helper: ensure we have 'YYYY-MM-DD' string from a DB date (which may be a JS Date or string)
function toDateYMD(d) {
  if (!d) return null;
  // If already a string in YYYY-MM-DD, return as-is
  if (typeof d === 'string') {
    // If it's an ISO-like string with time, convert to local YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    const dt = new Date(d);
    if (!isNaN(dt.getTime())) {
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    }
    return null;
  }
  // If Date instance or coercible, build local Y-M-D
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return null;
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

const app = express();

app.use(cors());
app.use(express.json());

// mount location-related APIs under /api
app.use('/api', locationsRouter);
// mount dashboard APIs
app.use('/api', dashboardRouter);
// mount attendance APIs (moved to server/attendanceRoutes.js)
app.use('/api', attendanceRouter);


// GET roles only
app.get('/api/roles', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT role_id, role_name FROM tbl_roles ORDER BY role_id'
    );
    res.json(rows);
  } catch (err) {
    console.error('Error fetching roles:', err);
    res.status(500).json({ error: 'Failed to fetch roles' });
  }
});

// GET users (no status join)
app.get('/api/users', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT 
         u.user_id,
         u.first_name,
         u.last_name,
         u.email,
         u.contact_no,
         r.role_name,
         u.status   -- numeric status (1 = active)
       FROM tbl_users u
       JOIN tbl_roles r ON u.role_id = r.role_id
       ORDER BY u.user_id DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// POST create new user
app.post('/api/users', async (req, res) => {
  try {
    const {
      first_name,
      last_name,
      email,
      password,
      contact_no,
      role_id,
    } = req.body;

    if (
      !first_name ||
      !last_name ||
      !email ||
      !password ||
      !role_id
    ) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const password_hash = await bcrypt.hash(password, 10);

    // status defaults to 1 in DB
    const [result] = await pool.query(
      `INSERT INTO tbl_users 
         (role_id, first_name, last_name, email, password_hash, contact_no)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [role_id, first_name, last_name, email, password_hash, contact_no || '']
    );

    res.status(201).json({
      user_id: result.insertId,
      first_name,
      last_name,
      email,
      role_id,
      contact_no,
      status: 1,
    });
  } catch (err) {
    console.error('Error creating user:', err);
    res.status(500).json({ error: 'Failed to create user' });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password)
      return res.status(400).json({ error: "Missing email or password" });

    const [users] = await pool.query(
      `SELECT user_id, role_id, first_name, last_name, email, password_hash 
       FROM tbl_users 
       WHERE email = ? LIMIT 1`,
      [email]
    );

    if (users.length === 0)
      return res.status(401).json({ error: "Invalid email or password" });

    const user = users[0];

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch)
      return res.status(401).json({ error: "Invalid email or password" });

    const token = jwt.sign(
      {
        user_id: user.user_id,
        email: user.email,
        role_id: user.role_id,
      },
      "your-secret-key",
      { expiresIn: "2h" }
    );

    res.json({
      token,
      user: {
        user_id: user.user_id,
        first_name: user.first_name,
        last_name: user.last_name,
        email: user.email,
        role_id: user.role_id,
      }
    });

  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ error: "Server error" });
  }
});


// === CLASS SCHEDULES API ===

// Get list of rooms for dropdown
app.get('/api/rooms', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT room_id, room_name, latitude, longitude, radius FROM tbl_rooms ORDER BY room_name'
    );
    res.json(rows);
  } catch (err) {
    console.error('Error fetching rooms:', err);
    res.status(500).json({ error: 'Failed to fetch rooms' });
  }
});

// Get list of subject offerings for dropdown
// Label: "ITE202 - BSITE1-01" etc.
app.get('/api/offerings', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT 
         so.offering_id,
         s.subject_code,
         s.subject_name,
         sec.section_name
       FROM tbl_subject_offerings so
       JOIN tbl_subject s   ON so.subject_id = s.subject_id
       JOIN tbl_sections sec ON so.section_id = sec.section_id
       ORDER BY s.subject_code, sec.section_name`
    );
    // Return the full rows so frontend can access subject_code, subject_name, section_name
    res.json(rows);
  } catch (err) {
    console.error('Error fetching offerings:', err);
    res.status(500).json({ error: 'Failed to fetch offerings' });
  }
});

// GET all class schedules (no date column)
app.get('/api/class-schedules', async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        cs.schedule_id,
        cs.room_id,
        cs.offering_id,
        cs.day_of_week,
        cs.start_time,
        cs.end_time,
        r.room_name,
        s.subject_code,
        s.subject_name,
        sec.section_name
      FROM tbl_class_schedules cs
      JOIN tbl_rooms r              ON cs.room_id = r.room_id
      JOIN tbl_subject_offerings so ON cs.offering_id = so.offering_id
      JOIN tbl_subject s            ON so.subject_id = s.subject_id
      JOIN tbl_sections sec         ON so.section_id = sec.section_id
      ORDER BY cs.day_of_week, cs.start_time
    `);
    res.json(rows);
  } catch (err) {
    console.error('Error fetching class schedules:', err);
    res.status(500).json({ error: 'Failed to fetch class schedules' });
  }
});


// Create new class schedule
// POST create new class schedule (no date)
app.post('/api/class-schedules', async (req, res) => {
  try {
    const { room_id, offering_id, day_of_week, start_time, end_time } = req.body;

    if (!room_id || !offering_id || !day_of_week || !start_time || !end_time) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const [result] = await pool.query(
      `
      INSERT INTO tbl_class_schedules (
        room_id,
        offering_id,
        day_of_week,
        start_time,
        end_time
      )
      VALUES (?, ?, ?, ?, ?)
    `,
      [room_id, offering_id, day_of_week, start_time, end_time]
    );

    res.status(201).json({
      schedule_id: result.insertId,
      room_id,
      offering_id,
      day_of_week,
      start_time,
      end_time,
    });

    // Asynchronously generate attendance rows for the current week so new schedule is visible immediately.
    // This is idempotent: generateAttendanceWeek inserts only missing rows.
    (async () => {
      try {
        const now = new Date();
        // compute Monday of current week
        const dow = now.getDay(); // 0=Sunday
        const monday = new Date(now);
        const delta = dow === 0 ? -6 : 1 - dow;
        monday.setDate(now.getDate() + delta);
        monday.setHours(0, 0, 0, 0);
        const sunday = new Date(monday);
        sunday.setDate(monday.getDate() + 6);
        const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const start_date = fmt(monday);
        const end_date = fmt(sunday);
        const genRes = await generateAttendanceWeek(start_date, end_date);
        console.log(`[SCHEDULE CREATE] generateAttendanceWeek inserted ${genRes.inserted} rows for ${genRes.rangeStart}..${genRes.rangeEnd}`);
      } catch (err) {
        console.error('[SCHEDULE CREATE] generateAttendanceWeek failed', err);
      }
    })();
    
    return;
  } catch (err) {
    console.error('Error creating class schedule:', err);
    res.status(500).json({ error: 'Failed to create class schedule' });
  }
});
app.get('/api/teachers', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
        user_id,
        first_name,
        last_name
      FROM tbl_users
      WHERE role_id = 5 -- 5 = teacher
        AND status = 1 -- active only
      ORDER BY last_name, first_name`
    );
    res.json(rows);
  } catch (err) {
    console.error('Error fetching teachers:', err);
    res.status(500).json({ error: 'Failed to fetch teachers' });
  }
});




// === ACADEMIC MANAGEMENT ENDPOINTS ===

// Departments
app.get('/api/departments', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT dept_id, dean_id, dept_name FROM tbl_departments ORDER BY dept_name');
    res.json(rows);
  } catch (err) {
    console.error('Error fetching departments:', err);
    res.status(500).json({ error: 'Failed to fetch departments' });
  }
});

app.post('/api/departments', async (req, res) => {
  try {
    const { dept_name, dean_id } = req.body;
    if (!dept_name) return res.status(400).json({ error: 'Missing dept_name' });
    const [result] = await pool.query('INSERT INTO tbl_departments (dept_name, dean_id) VALUES (?, ?)', [dept_name, dean_id || null]);
    res.status(201).json({ dept_id: result.insertId, dept_name, dean_id: dean_id || null });
  } catch (err) {
    console.error('Error creating department:', err);
    res.status(500).json({ error: 'Failed to create department' });
  }
});

// Programs
app.get('/api/programs', async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT p.program_id, p.head_id, p.dept_id, p.program_name, d.dept_name
      FROM tbl_programs p
      JOIN tbl_departments d ON p.dept_id = d.dept_id
      ORDER BY d.dept_name, p.program_name
    `);
    res.json(rows);
  } catch (err) {
    console.error('Error fetching programs:', err);
    res.status(500).json({ error: 'Failed to fetch programs' });
  }
});

app.post('/api/programs', async (req, res) => {
  try {
    const { program_name, dept_id, head_id } = req.body;
    if (!program_name || !dept_id) return res.status(400).json({ error: 'Missing required fields' });
    const [result] = await pool.query('INSERT INTO tbl_programs (program_name, dept_id, head_id) VALUES (?, ?, ?)', [program_name, dept_id, head_id || null]);
    res.status(201).json({ program_id: result.insertId, program_name, dept_id, head_id: head_id || null });
  } catch (err) {
    console.error('Error creating program:', err);
    res.status(500).json({ error: 'Failed to create program' });
  }
});

// Sections
app.get('/api/sections', async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT sec.section_id, sec.program_id, sec.section_name, p.program_name
      FROM tbl_sections sec
      JOIN tbl_programs p ON sec.program_id = p.program_id
      ORDER BY p.program_name, sec.section_name
    `);
    res.json(rows);
  } catch (err) {
    console.error('Error fetching sections:', err);
    res.status(500).json({ error: 'Failed to fetch sections' });
  }
});

app.post('/api/sections', async (req, res) => {
  try {
    const { program_id, section_name } = req.body;
    if (!program_id || !section_name) return res.status(400).json({ error: 'Missing required fields' });
    const [result] = await pool.query('INSERT INTO tbl_sections (program_id, section_name) VALUES (?, ?)', [program_id, section_name]);
    res.status(201).json({ section_id: result.insertId, program_id, section_name });
  } catch (err) {
    console.error('Error creating section:', err);
    res.status(500).json({ error: 'Failed to create section' });
  }
});

// Semesters
app.get('/api/semesters', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT semester_id, session_id, term, DATE_FORMAT(start_date, "%Y-%m-%d") AS start_date, DATE_FORMAT(end_date, "%Y-%m-%d") AS end_date FROM tbl_semesters ORDER BY start_date DESC');
    res.json(rows);
  } catch (err) {
    console.error('Error fetching semesters:', err);
    res.status(500).json({ error: 'Failed to fetch semesters' });
  }
});

app.post('/api/semesters', async (req, res) => {
  try {
    const { session_id, term, start_date, end_date } = req.body;
    if (!term || !start_date || !end_date) return res.status(400).json({ error: 'Missing required fields' });
    const [result] = await pool.query('INSERT INTO tbl_semesters (session_id, term, start_date, end_date) VALUES (?, ?, ?, ?)', [session_id || null, term, start_date, end_date]);
    res.status(201).json({ semester_id: result.insertId, session_id: session_id || null, term, start_date, end_date });
  } catch (err) {
    console.error('Error creating semester:', err);
    res.status(500).json({ error: 'Failed to create semester' });
  }
});

// Subjects
app.get('/api/subjects', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT subject_id, program_id, subject_code, subject_name FROM tbl_subject ORDER BY subject_code');
    res.json(rows);
  } catch (err) {
    console.error('Error fetching subjects:', err);
    res.status(500).json({ error: 'Failed to fetch subjects' });
  }
});

app.post('/api/subjects', async (req, res) => {
  try {
    const { program_id, subject_code, subject_name } = req.body;
    if (!program_id || !subject_code || !subject_name) return res.status(400).json({ error: 'Missing required fields' });
    const [result] = await pool.query('INSERT INTO tbl_subject (program_id, subject_code, subject_name) VALUES (?, ?, ?)', [program_id, subject_code, subject_name]);
    res.status(201).json({ subject_id: result.insertId, program_id, subject_code, subject_name });
  } catch (err) {
    console.error('Error creating subject:', err);
    res.status(500).json({ error: 'Failed to create subject' });
  }
});

// Subject Offerings
app.get('/api/subject-offerings', async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT so.offering_id, so.semester_id, so.section_id, so.subject_id, so.user_id,
             s.subject_code, s.subject_name, sec.section_name, sem.term
      FROM tbl_subject_offerings so
      JOIN tbl_subject s ON so.subject_id = s.subject_id
      JOIN tbl_sections sec ON so.section_id = sec.section_id
      JOIN tbl_semesters sem ON so.semester_id = sem.semester_id
      ORDER BY sem.start_date DESC, s.subject_code
    `);
    res.json(rows);
  } catch (err) {
    console.error('Error fetching subject offerings:', err);
    res.status(500).json({ error: 'Failed to fetch subject offerings' });
  }
});

app.post('/api/subject-offerings', async (req, res) => {
  try {
    const { semester_id, section_id, subject_id, user_id } = req.body;
    if (!semester_id || !section_id || !subject_id) return res.status(400).json({ error: 'Missing required fields' });
    const [result] = await pool.query('INSERT INTO tbl_subject_offerings (semester_id, section_id, subject_id, user_id) VALUES (?, ?, ?, ?)', [semester_id, section_id, subject_id, user_id || null]);
    res.status(201).json({ offering_id: result.insertId, semester_id, section_id, subject_id, user_id: user_id || null });
  } catch (err) {
    console.error('Error creating subject offering:', err);
    res.status(500).json({ error: 'Failed to create subject offering' });
  }
});

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
app.listen(PORT, HOST, async () => {
  console.log(`API server running on http://${HOST}:${PORT} (listening on all interfaces)`);

  // On startup, generate attendance for the current week (non-blocking). Keeps DB warm and avoids waiting for cron.
  (async () => {
    try {
      const now = new Date();
      const dow = now.getDay();
      const monday = new Date(now);
      const delta = dow === 0 ? -6 : 1 - dow;
      monday.setDate(now.getDate() + delta);
      monday.setHours(0, 0, 0, 0);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const start_date = fmt(monday);
      const end_date = fmt(sunday);
      const result = await generateAttendanceWeek(start_date, end_date);
      console.log(`[STARTUP] generateAttendanceWeek inserted ${result.inserted} rows for ${result.rangeStart}..${result.rangeEnd}`);
    } catch (err) {
      console.error('[STARTUP] generateAttendanceWeek failed', err);
    }
  })();
});

// CRON: run every Monday at 03:00 server time
// "0 3 * * 1" = minute 0, hour 3, day-of-week 1 (Monday)
cron.schedule("0 3 * * 1", async () => {
  try {
    console.log("[CRON] Starting weekly attendance generation...");

    // No explicit dates → uses default (today..today+6)
    const result = await generateAttendanceWeek(null, null);

    console.log(
      `[CRON] Done. Inserted ${result.inserted} rows for range ${result.rangeStart} to ${result.rangeEnd}.`
    );
  } catch (err) {
    console.error("[CRON] Error generating weekly attendance:", err);
  }
});
