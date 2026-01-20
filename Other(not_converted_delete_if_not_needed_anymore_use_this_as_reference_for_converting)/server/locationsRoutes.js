// locationsRoutes.js
import express from 'express';
import pool from './db.js';
import crypto from 'crypto';

const router = express.Router();

/**
 * BUILDINGS
 */

// GET all buildings
router.get('/buildings', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT building_id, building_name, location_description FROM tbl_buildings ORDER BY building_name'
    );
    res.json(rows);
  } catch (err) {
    console.error('Error fetching buildings:', err);
    res.status(500).json({ error: 'Failed to fetch buildings' });
  }
});

// CREATE building
router.post('/buildings', async (req, res) => {
  try {
    const { building_name, location_description } = req.body;

    if (!building_name || !location_description) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const [result] = await pool.query(
      `INSERT INTO tbl_buildings (building_name, location_description)
       VALUES (?, ?)`,
      [building_name, location_description]
    );

    res.status(201).json({
      building_id: result.insertId,
      building_name,
      location_description,
    });
  } catch (err) {
    console.error('Error creating building:', err);
    res.status(500).json({ error: 'Failed to create building' });
  }
});

/**
 * FLOORS
 */

// GET all floors (with building)
router.get('/floors', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT 
         f.floor_id,
         f.floor_name,
         f.baseline_altitude,
         f.floor_meter_vertical,
         b.building_id,
         b.building_name
       FROM tbl_floors f
       JOIN tbl_buildings b ON f.building_id = b.building_id
       ORDER BY b.building_name, f.floor_name`
    );
    res.json(rows);
  } catch (err) {
    console.error('Error fetching floors:', err);
    res.status(500).json({ error: 'Failed to fetch floors' });
  }
});

// CREATE floor
router.post('/floors', async (req, res) => {
  try {
    const { building_id, floor_name, baseline_altitude, floor_meter_vertical } = req.body;

    if (!building_id || !floor_name) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const [result] = await pool.query(
      `INSERT INTO tbl_floors (building_id, floor_name, baseline_altitude, floor_meter_vertical)
       VALUES (?, ?, ?, ?)`,
      [building_id, floor_name, baseline_altitude ?? null, floor_meter_vertical ?? null]
    );

    res.status(201).json({
      floor_id: result.insertId,
      building_id,
      floor_name,
      baseline_altitude: baseline_altitude ?? null,
      floor_meter_vertical: floor_meter_vertical ?? null,
    });
  } catch (err) {
    console.error('Error creating floor:', err);
    res.status(500).json({ error: 'Failed to create floor' });
  }
});

/**
 * ROOMS
 */

// GET all rooms (with building + floor)
router.get('/rooms', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT 
         r.room_id,
         r.room_name,
         r.latitude,
         r.longitude,
         r.radius,
         r.qr_token,
         r.qr_token_active,
         b.building_id,
         b.building_name,
         f.floor_id,
         f.floor_name,
         f.baseline_altitude
       FROM tbl_rooms r
       JOIN tbl_buildings b ON r.building_id = b.building_id
       JOIN tbl_floors f    ON r.floor_id = f.floor_id
       ORDER BY b.building_name, f.floor_name, r.room_name`
    );
    res.json(rows);
  } catch (err) {
    console.error('Error fetching rooms:', err);
    res.status(500).json({ error: 'Failed to fetch rooms' });
  }
});

// CREATE room
router.post('/rooms', async (req, res) => {
  try {
    const {
      building_id,
      floor_id,
      room_name,
      latitude,
      longitude,
      radius,
    } = req.body;

    if (!building_id || !floor_id || !room_name) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const latVal = latitude ?? 0;
    const lonVal = longitude ?? 0;
    const radiusVal = radius ?? 10;

    // generate secure token
    const token = crypto.randomBytes(16).toString('hex');

    const [result] = await pool.query(
      `INSERT INTO tbl_rooms 
         (building_id, floor_id, latitude, longitude, radius, room_name, qr_token, qr_token_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [building_id, floor_id, latVal, lonVal, radiusVal, room_name, token, 1]
    );

    res.status(201).json({
      room_id: result.insertId,
      building_id,
      floor_id,
      latitude: latVal,
      longitude: lonVal,
      radius: radiusVal,
      room_name,
      qr_token: token,
      qr_token_active: 1,
    });
  } catch (err) {
    console.error('Error creating room:', err);
    res.status(500).json({ error: 'Failed to create room' });
  }
});

// GET room by QR token (scanner will send token only)
router.get('/rooms/qr/:token', async (req, res) => {
  try {
    const { token } = req.params;
    if (!token) return res.status(400).json({ error: 'missing_token' });

    const [rows] = await pool.query(
      `SELECT r.room_id, r.room_name, r.latitude, r.longitude, r.radius, r.qr_token_active,
              b.building_id, b.building_name, f.floor_id, f.floor_name, f.baseline_altitude
       FROM tbl_rooms r
       JOIN tbl_buildings b ON r.building_id = b.building_id
       JOIN tbl_floors f ON r.floor_id = f.floor_id
       WHERE r.qr_token = ? LIMIT 1`,
      [token]
    );

    if (!rows.length) return res.status(404).json({ error: 'room_not_found' });
    const room = rows[0];
    if (!room.qr_token_active) return res.status(403).json({ error: 'qr_disabled' });

    res.json(room);
  } catch (err) {
    console.error('Error fetching room by qr token:', err);
    res.status(500).json({ error: 'Failed to fetch room' });
  }
});

// GET single room (admin) including qr token
router.get('/rooms/:id', async (req, res) => {
  try {
    const roomId = Number(req.params.id);
    if (!roomId) return res.status(400).json({ error: 'invalid_room_id' });

    const [rows] = await pool.query(
      `SELECT 
         r.room_id,
         r.room_name,
         r.latitude,
         r.longitude,
         r.radius,
         r.qr_token,
         r.qr_token_active,
         b.building_id,
         b.building_name,
         f.floor_id,
         f.floor_name,
         f.baseline_altitude
       FROM tbl_rooms r
       JOIN tbl_buildings b ON r.building_id = b.building_id
       JOIN tbl_floors f    ON r.floor_id = f.floor_id
       WHERE r.room_id = ? LIMIT 1`,
      [roomId]
    );

    if (!rows.length) return res.status(404).json({ error: 'room_not_found' });
    res.json(rows[0]);
  } catch (err) {
    console.error('Error fetching room:', err);
    res.status(500).json({ error: 'Failed to fetch room' });
  }
});

// POST regenerate QR token for a room
router.post('/rooms/:id/qr/regenerate', async (req, res) => {
  try {
    const roomId = Number(req.params.id);
    if (!roomId) return res.status(400).json({ error: 'invalid_room_id' });
    const newToken = crypto.randomBytes(16).toString('hex');
    await pool.query(`UPDATE tbl_rooms SET qr_token = ?, qr_token_active = 1 WHERE room_id = ?`, [newToken, roomId]);
    res.json({ ok: true, room_id: roomId, qr_token: newToken, qr_token_active: 1 });
  } catch (err) {
    console.error('Error regenerating qr token:', err);
    res.status(500).json({ error: 'Failed to regenerate token' });
  }
});

// POST toggle qr active/inactive
router.post('/rooms/:id/qr/toggle-active', async (req, res) => {
  try {
    const roomId = Number(req.params.id);
    const { active } = req.body; // boolean expected
    if (!roomId) return res.status(400).json({ error: 'invalid_room_id' });
    const val = active ? 1 : 0;
    await pool.query(`UPDATE tbl_rooms SET qr_token_active = ? WHERE room_id = ?`, [val, roomId]);
    res.json({ ok: true, room_id: roomId, qr_token_active: val });
  } catch (err) {
    console.error('Error toggling qr token active state:', err);
    res.status(500).json({ error: 'Failed to toggle qr token' });
  }
});

export default router;
