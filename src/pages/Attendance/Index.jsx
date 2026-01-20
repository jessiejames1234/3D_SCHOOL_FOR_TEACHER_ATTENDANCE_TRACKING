import React from 'react';
import Modal from '../../components/Modal.jsx';
// Ensure these components exist in your project or adjust imports
import { apiGet, apiPost } from '../../services/api.js';

const API_BASE = (typeof window !== 'undefined' && window.API_BASE) ? window.API_BASE : '/server-php/api';

// --- Helpers ---
const deg2rad = (deg) => (deg * Math.PI) / 180;

const getDistanceMeters = (lat1, lon1, lat2, lon2) => {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return Infinity;
  const R = 6371000;
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

const isInsideBox = (coords, room) => {
  if (!coords || !room) return false;
  const metersPerDegLat = 111320;
  const deltaLat = Number(room.radius) / metersPerDegLat;
  const latRad = deg2rad(Number(room.latitude || 0));
  const metersPerDegLon = Math.max(1e-6, metersPerDegLat * Math.cos(latRad));
  const deltaLon = Number(room.radius) / metersPerDegLon;
  
  const minLat = Number(room.latitude) - deltaLat;
  const maxLat = Number(room.latitude) + deltaLat;
  const minLon = Number(room.longitude) - deltaLon;
  const maxLon = Number(room.longitude) + deltaLon;

  return coords.latitude >= minLat && coords.latitude <= maxLat && 
         coords.longitude >= minLon && coords.longitude <= maxLon;
};

const formatDateYMD = (d) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const formatTime12 = (value) => {
  if (!value) return '—';
  // Handle cases where value might be just HH:MM:SS or ISO
  const timeStr = value.includes('T') ? value : `1970-01-01T${value}`;
  const d = new Date(timeStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

const getFlagLabel = (flagId) => {
  switch (flagId) {
    case 1: return 'NA';
    case 2: return 'Present';
    case 3: return 'Absent';
    case 4: return 'Excused';
    case 5: return 'Late';
    default: return '—';
  }
};

export default function AttendanceIndex() {
  const [userId, setUserId] = React.useState(null);
  const [teacherName, setTeacherName] = React.useState('');
  
  const [records, setRecords] = React.useState([]);
  const [rooms, setRooms] = React.useState([]);
  const [floors, setFloors] = React.useState([]);
  
  const [coords, setCoords] = React.useState(null);
  const [errorMessage, setErrorMessage] = React.useState(null);
  const [filterMode, setFilterMode] = React.useState('today');
  
  const [actionAllowed, setActionAllowed] = React.useState(false);
  const [allowAt, setAllowAt] = React.useState(null);
  const [currentAction, setCurrentAction] = React.useState(null);
  
  const [isCameraVisible, setIsCameraVisible] = React.useState(false);
  const [detectedFloor, setDetectedFloor] = React.useState(null);
  // Debug preview for diagnosing camera issues
  const debugVideoRef = React.useRef(null);
  const previewStreamRef = React.useRef(null);
  const [previewActive, setPreviewActive] = React.useState(false);
  const scannerStartedRef = React.useRef(false);
  // Keep a stable ref to the latest handleCheckNow to avoid restarting the scanner when
  // React re-creates the handleCheckNow callback due to other state updates (e.g. polling)
  const handleCheckNowRef = React.useRef(null);
  
  // Next Schedule Logic
  const [nextSchedule, setNextSchedule] = React.useState(null);
  const [nextStartDate, setNextStartDate] = React.useState(null);
  const [nextSecondsLeft, setNextSecondsLeft] = React.useState(null);

  const [cameraPermission, setCameraPermission] = React.useState('prompt');

  const lastCoordsRef = React.useRef(null);
  const watchIdRef = React.useRef(null);
  const pollingRef = React.useRef(null);
  const isFetchingRef = React.useRef(false);
  const pausedPollingRef = React.useRef(false);

  const ACCURACY_THRESHOLD_METERS = 30;
  const LOCATION_DISTANCE_INTERVAL_METERS = 5;

  // --- Init ---
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const uid = params.get('userId');
    const nameParam = params.get('name') || '';
    if (uid) {
      setUserId(Number(uid));
      setTeacherName(nameParam);
      return;
    }
    // fallback: try reading logged-in user from localStorage (AuthContext stores 'user')
    try {
      const stored = localStorage.getItem('user');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && (parsed.user_id || parsed.id || parsed.userId)) {
          const resolvedId = parsed.user_id || parsed.id || parsed.userId;
          setUserId(Number(resolvedId));
          setTeacherName((parsed.first_name && parsed.last_name) ? `${parsed.first_name} ${parsed.last_name}` : (nameParam || parsed.name || ''));
          return;
        }
      }
    } catch (e) {}
    // no userId found
    setUserId(null);
    setTeacherName(nameParam || '');
  }, []);

  // Fetch rooms & floors on mount regardless of userId so nearest-room and floor info is available
  React.useEffect(() => {
    (async () => {
      try {
        const [roomsData, floorsData] = await Promise.all([apiGet('rooms'), apiGet('floors')]);
        if (Array.isArray(roomsData)) setRooms(roomsData);
        if (Array.isArray(floorsData)) setFloors(floorsData);
      } catch (err) {
        console.error('Failed loading rooms/floors (initial):', err);
      }
    })();
  }, []);

  const loadMyAttendance = React.useCallback(async () => {
    if (!userId || isFetchingRef.current) return;
    isFetchingRef.current = true;
    try {
      const data = await apiGet(`attendance?teacher_id=${userId}`);
      setRecords(Array.isArray(data) ? data : []);
      setErrorMessage(null);
    } catch (err) {
      setErrorMessage(err && err.message ? `Network Error: ${err.message}` : 'Network Error');
    } finally {
      isFetchingRef.current = false;
    }
  }, [userId]);

  const startLocationTracking = React.useCallback(() => {
    if (!('geolocation' in navigator)) {
      setErrorMessage('Geolocation is not supported.');
      return;
    }
    try {
      watchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          const newCoords = pos.coords;
          
          // Throttle updates based on distance
          const last = lastCoordsRef.current;
          if (last) {
            const dist = getDistanceMeters(newCoords.latitude, newCoords.longitude, last.latitude, last.longitude);
            if (dist < LOCATION_DISTANCE_INTERVAL_METERS) return; 
          }
          
          lastCoordsRef.current = newCoords;
          setCoords(newCoords);
          // Auto-clear GPS errors on success
          setErrorMessage(null);
        },
        (err) => {
          setErrorMessage(`GPS Error: ${err && err.message ? err.message : String(err)}`);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
      );
    } catch (err) {
      setErrorMessage('Failed to start geolocation: ' + (err.message || err));
    }
  }, []);

  // --- Initial Data Load ---
  React.useEffect(() => {
    if (!userId) return;

    (async () => {
      try {
        const [roomsData, floorsData] = await Promise.all([
          apiGet('rooms'),
          apiGet('floors')
        ]);
        if (Array.isArray(roomsData)) setRooms(roomsData);
        if (Array.isArray(floorsData)) setFloors(floorsData);
      } catch (err) {
        console.error('Failed loading rooms/floors', err);
      }
    })();

    loadMyAttendance();
    startLocationTracking();

    pollingRef.current = setInterval(loadMyAttendance, 5000);

    return () => {
      if (watchIdRef.current) navigator.geolocation.clearWatch(watchIdRef.current);
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, [userId, loadMyAttendance, startLocationTracking]);

  // --- Floor & Room Logic ---
  
  const detectFloorFromAltitude = React.useCallback((alt, buildingId = null) => {
    if (alt == null || !floors.length) return null;
    // Narrow candidates by building if known
    const candidates = buildingId ? floors.filter(f => f.building_id === buildingId) : floors;
    if (!candidates.length) return null;

    let best = null;
    for (const f of candidates) {
      if (f.baseline_altitude == null) continue;
      const diff = Math.abs(Number(f.baseline_altitude) - Number(alt));
      if (!best || diff < best.diff) {
        best = { diff, floor: f };
      }
    }
    return best ? best.floor : null;
  }, [floors]);

  const findNearestRoom = React.useCallback((coords) => {
    if (!coords || !rooms.length) return null;

    // 1. Filter by 2D bounding box
    let candidates = rooms.filter(room => isInsideBox(coords, room));
    // If no rooms contain the coords, fall back to nearest rooms globally but only within a reasonable radius
    const NEAREST_FALLBACK_METERS = 100; // show nearest room if within 100m
    if (!candidates.length) {
      // compute horizontal distances to all rooms and keep those within fallback range
      const within = [];
      for (const room of rooms) {
        if (room.latitude == null || room.longitude == null) continue;
        const d = getDistanceMeters(coords.latitude, coords.longitude, room.latitude, room.longitude);
        if (d <= NEAREST_FALLBACK_METERS) within.push({ room, dist: d });
      }
      // if we found any within fallback, use them as candidates sorted by distance
      if (within.length) {
        within.sort((a,b)=> a.dist - b.dist);
        candidates = within.map(w => w.room);
      } else {
        // no close rooms — still allow global nearest as last resort (but caller can decide to ignore)
        // Find absolute nearest
        let best = null; let bestDist = Infinity;
        for (const room of rooms) {
          if (room.latitude == null || room.longitude == null) continue;
          const d = getDistanceMeters(coords.latitude, coords.longitude, room.latitude, room.longitude);
          if (d < bestDist) { bestDist = d; best = room; }
        }
        return best;
      }
    }

    // 2. If Altitude is available, use 3D logic
    const alt = typeof coords.altitude === 'number' ? coords.altitude : null;
    if (alt != null && Array.isArray(floors) && floors.length) {
      const preferred = [];
      
      for (const room of candidates) {
        // Try to find room's floor data
        const roomFloor = room.floor_id ? floors.find(f => f.floor_id === room.floor_id) : null;
        const buildingId = room.building_id || (roomFloor ? roomFloor.building_id : null);
        
        let baseline = null;
        let vertical = null;

        if (roomFloor && roomFloor.baseline_altitude != null) {
          baseline = Number(roomFloor.baseline_altitude);
          vertical = roomFloor.floor_meter_vertical != null ? Number(roomFloor.floor_meter_vertical) : null;
        } else if (buildingId) {
          // Fallback: try to guess floor from altitude for this building
          const matchedFloor = detectFloorFromAltitude(alt, buildingId);
          if (matchedFloor && matchedFloor.floor_id === room.floor_id && matchedFloor.baseline_altitude != null) {
            baseline = Number(matchedFloor.baseline_altitude);
            vertical = matchedFloor.floor_meter_vertical != null ? Number(matchedFloor.floor_meter_vertical) : null;
          }
        }

        if (baseline != null) {
          const diff = Math.abs(baseline - Number(alt));
          // Use dynamic tolerance from TSX
          const tolerance = vertical != null ? vertical / 2 : 1.5;
          
          if (diff <= tolerance) {
            const dist = getDistanceMeters(coords.latitude, coords.longitude, room.latitude, room.longitude);
            preferred.push({ room, dist });
          }
        }
      }

      if (preferred.length) {
        preferred.sort((a, b) => a.dist - b.dist);
        return preferred[0].room;
      }
    }

    // 3. Nearest by horizontal distance among candidates
    let best = null;
    let bestDist = Infinity;
    for (const room of candidates) {
      const d = getDistanceMeters(coords.latitude, coords.longitude, room.latitude, room.longitude);
      if (d < bestDist) {
        bestDist = d;
        best = room;
      }
    }
    return best;
  }, [rooms, floors, detectFloorFromAltitude]);

  // Helper to get a nice nearest-room label including distance and inferred floor
  const getNearestRoomLabel = (coords) => {
    if (!coords) return { name: '...', floor: '...' };
    const room = findNearestRoom(coords);
    if (!room) return { name: '...', floor: '...' };
    const dist = getDistanceMeters(coords.latitude, coords.longitude, room.latitude, room.longitude);
    const roomFloor = (room.floor_id && floors.length) ? floors.find(f => f.floor_id === room.floor_id) : null;
    const floorName = roomFloor ? roomFloor.floor_name : (detectFloorFromAltitude(coords?.altitude, room.building_id)?.floor_name || '...');
    return { name: `${room.room_name || 'Unnamed'} (${Math.round(dist)}m)`, floor: floorName };
  };

  // --- Permission Watcher (Web Specific) ---
  React.useEffect(() => {
    if (!('permissions' in navigator)) return;
    let mounted = true;
    try {
      navigator.permissions.query({ name: 'camera' }).then(status => {
        if (!mounted) return;
        setCameraPermission(status.state || 'prompt');
        status.onchange = () => { if (mounted) setCameraPermission(status.state || 'prompt'); };
      }).catch(() => {});
    } catch (e) {}
    return () => { mounted = false; };
  }, []);

  // --- Schedule Logic ---

  // Strict active check (for Action Button)
  const findActiveSchedule = React.useCallback(() => {
    const now = new Date();
    const todayStr = formatDateYMD(now);
    // Optimization: Filter by today first
    const todays = records.filter(r => r.date === todayStr);
    
    return todays.find(r => {
      if (!r.start_time || !r.end_time) return false;
      const start = new Date(`${r.date}T${r.start_time}`);
      const end = new Date(`${r.date}T${r.end_time}`);
      return now >= start && now <= end;
    });
  }, [records]);

  // Fuzzy check (for List Sorting) - Matches TSX 'findTodayCurrentRecord'
  const findTodayCurrentRecord = React.useCallback(() => {
    const now = new Date();
    const todayStr = formatDateYMD(now);
    const todays = records.filter(r => r.date === todayStr);
    if (!todays.length) return null;

    // 1. Active now?
    const active = todays.find(r => {
      const start = new Date(`${r.date}T${r.start_time}`);
      const end = new Date(`${r.date}T${r.end_time}`);
      return now >= start && now <= end;
    });
    if (active) return active;

    // 2. Else nearest?
    let best = null;
    for (const r of todays) {
      const start = new Date(`${r.date}T${r.start_time}`);
      if (!best) {
        best = { r, start };
      } else {
        const bestDiff = Math.abs(best.start.getTime() - now.getTime());
        const curDiff = Math.abs(start.getTime() - now.getTime());
        if (curDiff < bestDiff) best = { r, start };
      }
    }
    return best ? best.r : null;
  }, [records]);

  const computeActionState = React.useCallback((rec) => {
    if (!rec) return { allowed: false, action: null, allowAt: null, predictedFlag: null };
    const now = new Date();
    const classStart = new Date(`${rec.date}T${rec.start_time}`);
    const classEnd = new Date(`${rec.date}T${rec.end_time}`);

    let action = null;
    if (!rec.time_in) action = 'check-in';
    else if (!rec.time_check) action = 'mid-check';
    else if (!rec.time_out) action = 'check-out';
    else return { allowed: false, action: null, allowAt: null, predictedFlag: null };

    if (action === 'check-in') {
      if (now < classStart) return { allowed: false, allowAt: classStart.toISOString(), action, predictedFlag: null };
      const presentEnd = new Date(classStart.getTime() + 15 * 60000);
      const predictedFlag = now <= presentEnd ? 'present' : 'late';
      return { allowed: true, allowAt: null, action, predictedFlag };
    }

    if (action === 'mid-check') {
      const center = new Date(classStart.getTime() + (classEnd.getTime() - classStart.getTime()) / 2);
      const midStart = new Date(center.getTime() - 10 * 60000);
      if (now < midStart) return { allowed: false, allowAt: midStart.toISOString(), action, predictedFlag: null };
      const predictedFlag = (now >= midStart && now <= new Date(center.getTime() + 10 * 60000)) ? 'present' : 'late';
      return { allowed: true, allowAt: null, action, predictedFlag };
    }

    // check-out
    const outStart = new Date(classEnd.getTime() - 15 * 60000);
    if (now < outStart) return { allowed: false, allowAt: outStart.toISOString(), action, predictedFlag: null };
    if (now > classEnd) return { allowed: false, allowAt: null, action, predictedFlag: null };
    return { allowed: true, allowAt: null, action, predictedFlag: 'present' };
  }, []);

  const computeNextSchedule = React.useCallback(() => {
    if (!records || !records.length) {
      setNextSchedule(null); setNextStartDate(null); setNextSecondsLeft(null);
      return;
    }
    const now = new Date();
    let best = null;
    let bestStart = null;

    for (const r of records) {
      const st = new Date(`${r.date}T${r.start_time}`);
      if (st.getTime() >= now.getTime()) {
        if (!bestStart || st < bestStart) {
          best = r;
          bestStart = st;
        }
      }
    }

    if (!best) {
      setNextSchedule(null); setNextStartDate(null); setNextSecondsLeft(null);
      return;
    }
    setNextSchedule(best);
    setNextStartDate(bestStart);
    setNextSecondsLeft(Math.max(0, Math.ceil((bestStart.getTime() - Date.now()) / 1000)));
  }, [records]);

  // Effects for Action State and Next Schedule
  React.useEffect(() => {
    computeNextSchedule();
  }, [records, computeNextSchedule]);

  React.useEffect(() => {
    if (!nextStartDate) {
      setNextSecondsLeft(null);
      return;
    }
    const tick = () => {
      setNextSecondsLeft(Math.max(0, Math.ceil((nextStartDate.getTime() - Date.now()) / 1000)));
    };
    tick();
    const iv = setInterval(tick, 1000);
    return () => clearInterval(iv);
  }, [nextStartDate]);

  React.useEffect(() => {
    const active = findActiveSchedule();
    const st = computeActionState(active);
    setActionAllowed(st.allowed);
    setAllowAt(st.allowAt);
    setCurrentAction(st.action);
    computeNextSchedule();
  }, [records, findActiveSchedule, computeActionState, computeNextSchedule]);

  // Derived State for UI
  const currentRoomObj = React.useMemo(() => {
    const active = findActiveSchedule();
    return active ? rooms.find(r => r.room_id === active.room_id) || null : null;
  }, [records, rooms, findActiveSchedule]);

  const currentDist = React.useMemo(() => (coords && currentRoomObj) 
    ? getDistanceMeters(coords.latitude, coords.longitude, Number(currentRoomObj.latitude), Number(currentRoomObj.longitude)) 
    : null, 
  [coords, currentRoomObj]);

  const isInRoomBox = coords && currentRoomObj ? isInsideBox(coords, currentRoomObj) : false;
  const isOutOfRange = currentRoomObj ? !isInRoomBox : false;

  // Filter List Logic (Restored strict parity with TSX sorting)
  const filteredRecords = React.useMemo(() => {
    const todayStr = formatDateYMD(new Date());
    if (!records.length) return [];

    if (filterMode === 'today') {
      const todays = records.filter(r => r.date === todayStr);
      // Pin current/nearest record to top
      const current = findTodayCurrentRecord();
      if (current) {
        const others = todays.filter(r => r.attendance_id !== current.attendance_id);
        // others sorted by start_time
        others.sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''));
        return [current, ...others];
      }
      return todays.sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''));
    }

    if (filterMode === 'past') {
      return records.filter(r => r.date < todayStr)
        .sort((a, b) => b.date.localeCompare(a.date) || (b.start_time || '').localeCompare(a.start_time || ''));
    }

    if (filterMode === 'future') {
      return records.filter(r => r.date > todayStr)
        .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time || '').localeCompare(b.start_time || ''));
    }
    return [];
  }, [records, filterMode, findTodayCurrentRecord]);

  // --- Display Helpers ---
  const renderWrongFloorMessage = () => {
    if (!errorMessage) return null;
    if (!String(errorMessage).includes('wrong_floor')) return null;
    return (
      React.createElement('div', { style: { padding: 10, backgroundColor: '#fff3cd', color: '#856404', borderRadius: 5, margin: '10px 0', textAlign: 'center', border: '1px solid #ffeeba' } },
        'Your device altitude indicates you may be on a different floor. Move to the correct floor or contact the administrator.'
      )
    );
  };

  const nextCountdownStr = () => {
    if (nextSecondsLeft == null) return null;
    if (nextSecondsLeft <= 0) return 'now';
    const days = Math.floor(nextSecondsLeft / 86400);
    const hours = Math.floor((nextSecondsLeft % 86400) / 3600);
    const mins = Math.floor((nextSecondsLeft % 3600) / 60);
    const secs = nextSecondsLeft % 60;
    
    // Format: "1d 02:30:05" or "02:30:05"
    const h = String(hours).padStart(2, '0');
    const m = String(mins).padStart(2, '0');
    const s = String(secs).padStart(2, '0');
    
    if (days > 0) return `${days}d ${h}:${m}:${s}`;
    return `${h}:${m}:${s}`;
  };

  // --- Actions ---

  const openScannerWithPermission = async () => {
    if (cameraPermission === 'denied') {
      setErrorMessage('Camera permission is denied — enable it in browser settings.');
      return;
    }
    if (cameraPermission === 'prompt') {
      try {
        // Request rear camera explicitly to trigger permission prompt for camera on mobile
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        // Immediately stop tracks — we only wanted to prompt for permission now
        try { stream.getTracks().forEach(t => t.stop()); } catch (e) {}
        setCameraPermission('granted');
      } catch (e) {
        setCameraPermission('denied');
        setErrorMessage('Camera access denied.');
        return;
      }
    }
    // Pause background polling while scanner is active to avoid camera restarts
    try {
      if (pollingRef.current) {
        clearInterval(pollingRef.current);
        pollingRef.current = null;
        pausedPollingRef.current = true;
      }
    } catch(e) {}
    setIsCameraVisible(true);
  };

  // When the camera modal closes, resume polling if we paused it earlier
  React.useEffect(() => {
    if (!isCameraVisible && pausedPollingRef.current) {
      try {
        // restart polling only if not already running and userId available
        if (!pollingRef.current && userId) {
          pollingRef.current = setInterval(loadMyAttendance, 5000);
        }
      } catch (e) {}
      pausedPollingRef.current = false;
    }
    // If camera opened while polling not yet started, nothing to do
  }, [isCameraVisible, userId, loadMyAttendance]);

  const handleCheckNow = React.useCallback(async (scannedQrToken = null) => {
    setErrorMessage(null); // Clear previous errors

    const rec = findActiveSchedule();
    if (!rec) {
      if (scannedQrToken) {
        alert('No active schedule found.');
        setIsCameraVisible(false);
      } else {
        alert('No active schedule found.');
      }
      return;
    }

    if (!scannedQrToken) {
      if (!actionAllowed) return alert('Action not allowed at this time.');
      if (!coords) return alert('Waiting for GPS coordinates.');
      if (!currentRoomObj) return alert('Room data not found.');
      if (isOutOfRange) return alert('You are out of range. Move closer to the room.');
      if (coords.accuracy > ACCURACY_THRESHOLD_METERS) return alert('Poor GPS accuracy.');
    }

    const payload = {
      schedule_id: rec.schedule_id,
      user_id: userId,
      date: rec.date,
      latitude: coords?.latitude || 0,
      longitude: coords?.longitude || 0,
      accuracy: coords?.accuracy || 100,
      altitude: coords?.altitude || null,
      altitudeAccuracy: coords?.altitudeAccuracy || 100,
      qr_token: scannedQrToken || null,
    };

    try {
      const endpoint = currentAction ? `attendance/${currentAction}` : 'attendance/check-in';
      const data = await apiPost(endpoint, payload);

      // Optimistic Update
      if (data && data.attendance) {
        const att = data.attendance;
        setRecords(prev => {
          try {
            const idx = prev.findIndex(r => (r.attendance_id && att.attendance_id && r.attendance_id === att.attendance_id) || (r.schedule_id === att.schedule_id && r.date === att.date));
            if (idx >= 0) {
              const copy = prev.slice();
              copy[idx] = { ...copy[idx], ...att };
              return copy;
            }
            return [att, ...prev];
          } catch (e) { return prev; }
        });
        
        // Update detected floor if server returns it
        if (data.attendance.floor_id) {
          const serverFloor = floors.find(f => f.floor_id === Number(data.attendance.floor_id));
          if (serverFloor) setDetectedFloor(serverFloor);
        }
      } else {
        await loadMyAttendance();
      }

      alert(`Success: ${data.message || 'OK'}`);
      setIsCameraVisible(false);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      alert(`Error: ${msg}`);
      setErrorMessage(msg);
      if (scannedQrToken) setIsCameraVisible(false);
    }
  }, [findActiveSchedule, actionAllowed, coords, currentRoomObj, isOutOfRange, userId, currentAction, floors, loadMyAttendance]);

  // Keep the ref updated with the latest callback instance
  React.useEffect(() => {
    handleCheckNowRef.current = handleCheckNow;
  }, [handleCheckNow]);

  // Helper: dynamically load html5-qrcode script from multiple CDNs with fallback
  const ensureHtml5QrcodeLoaded = async () => {
    if (typeof window === 'undefined') return;
    if (window.Html5Qrcode || window.Html5QrcodeScanner) return;

    // If a loader tag already present, wait for it
    const existing = document.querySelector('script[data-html5qrcode]');
    if (existing) {
      await new Promise((resolve, reject) => {
        if (existing.getAttribute('data-loaded') === '1') return resolve();
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', () => reject(new Error('Failed loading html5-qrcode script')));
      });
      if (window.Html5Qrcode || window.Html5QrcodeScanner) return;
      throw new Error('html5-qrcode loaded but globals not exposed');
    }

    const cdns = [
      'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.7/minified/html5-qrcode.min.js',
      'https://unpkg.com/html5-qrcode@2.3.7/minified/html5-qrcode.min.js',
      'https://rawcdn.githack.com/mebjas/html5-qrcode/v2.3.7/minified/html5-qrcode.min.js'
    ];

    let lastErr = null;
    for (const src of cdns) {
      try {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = src;
          s.async = true;
          s.setAttribute('data-html5qrcode', '1');
          s.onload = () => {
            s.setAttribute('data-loaded', '1');
            // allow a short tick for globals
            setTimeout(() => {
              if (window.Html5Qrcode || window.Html5QrcodeScanner) resolve();
              else reject(new Error('html5-qrcode did not expose expected globals after load'));
            }, 50);
          };
          s.onerror = () => reject(new Error('Failed to load html5-qrcode from ' + src));
          document.head.appendChild(s);
        });
        // success
        return;
      } catch (err) {
        lastErr = err;
        // remove any failed script tag to avoid clutter
        try {
          const failed = document.querySelector('script[data-html5qrcode]');
          if (failed && failed.getAttribute('src') === src) failed.parentNode.removeChild(failed);
        } catch (e) {}
        // try next CDN
      }
    }

    throw lastErr || new Error('All CDNs failed for html5-qrcode');
  };

  // QR Scanner Effect
  React.useEffect(() => {
    if (!isCameraVisible) return;

    let activeScanner = null;
    let usingScannerUI = false;
    let stopped = false;

    const startScanner = async () => {
      try {
        // Ensure library is present; try to load it dynamically if missing
        if (typeof window.Html5Qrcode === 'undefined' && typeof window.Html5QrcodeScanner === 'undefined') {
          try {
            await ensureHtml5QrcodeLoaded();
          } catch (err) {
            setErrorMessage('QR library failed to load: ' + (err && err.message ? err.message : String(err)));
            return;
          }
        }

        // Start a short debug preview using getUserMedia to verify camera access
        try {
          if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && debugVideoRef.current) {
            const previewStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
            previewStreamRef.current = previewStream;
            try { debugVideoRef.current.srcObject = previewStream; } catch (e) {}
            // try to play the video element (some browsers return a promise)
            try { const p = debugVideoRef.current.play(); if (p && p.then) p.catch(()=>{}); } catch(e){}
            setPreviewActive(true);
          }
        } catch (err) {
          // preview failed, but continue to try library startup — record error for user
          setErrorMessage('Camera preview failed: ' + (err && err.message ? err.message : String(err)));
        }

        // Try to discover camera devices now (so cameraId is always defined)
        let cameraId = null;
        if (typeof window.Html5Qrcode !== 'undefined') {
          try {
            const cams = await window.Html5Qrcode.getCameras();
            if (Array.isArray(cams) && cams.length) {
              let preferred = cams.find(c => /back|rear|environment|rear camera/i.test(c.label));
              if (!preferred) preferred = cams[cams.length - 1];
              cameraId = preferred && (preferred.id || preferred.deviceId || preferred.cameraId) ? (preferred.id || preferred.deviceId || preferred.cameraId) : null;
            }
          } catch (e) {
            cameraId = null;
          }
        }

        // If we started a preview, stop it before handing camera to html5-qrcode to avoid "Could not start video source" (device busy)
        const stopPreviewIfAny = () => {
          try {
            if (previewStreamRef.current) {
              previewStreamRef.current.getTracks().forEach(t => { try { t.stop(); } catch(e){} });
              previewStreamRef.current = null;
            }
            setPreviewActive(false);
            if (debugVideoRef.current) {
              try { debugVideoRef.current.srcObject = null; } catch (e) {}
            }
          } catch (e) {}
        };

        // stop preview before starting the scanner to free the camera device
        stopPreviewIfAny();
        // prevent double-starts
        if (scannerStartedRef.current) return;
        const html5QrCode = new window.Html5Qrcode('qr-scanner-container');
        activeScanner = html5QrCode;

        const config = { fps: 10, qrbox: { width: 250, height: 250 } };
        const cameraOrConstr = cameraId || { facingMode: 'environment' };

        try {
          await html5QrCode.start(
            cameraOrConstr,
            config,
            (decodedText) => {
              try { html5QrCode.stop(); } catch (e) {}
              try { html5QrCode.clear(); } catch (e) {}
              if (!stopped) setIsCameraVisible(false);
              // call the latest handler via ref to avoid effect re-triggers
              try { if (handleCheckNowRef.current) handleCheckNowRef.current(decodedText); } catch(e){}
            },
            (_error) => {
              // ignore per-frame scan failures
            }
          );
          scannerStartedRef.current = true;
        } catch (startErr) {
          // Provide clearer guidance for common errors
          const em = (startErr && startErr.message) ? startErr.message : String(startErr);
          if (em.toLowerCase().includes('notreadable') || em.toLowerCase().includes('could not start video')) {
            setErrorMessage('Camera busy or inaccessible. Close other apps/tabs using the camera and try again.');
          } else if (em.toLowerCase().includes('notallowed') || em.toLowerCase().includes('permission')) {
            setErrorMessage('Camera permission denied. Allow camera access in browser/site settings.');
          } else {
            setErrorMessage('Failed to start QR scanner: ' + em);
          }
          try { html5QrCode.clear(); } catch (e) {}
          return;
        }
        return;
      } catch (err) {
        setErrorMessage('Failed to start QR scanner: ' + (err && err.message ? err.message : String(err)));
      }
    };

    startScanner();

    return () => {
      stopped = true;
      scannerStartedRef.current = false;
      // stop debug preview stream if active
      try {
        if (previewStreamRef.current) {
          previewStreamRef.current.getTracks().forEach(t => { try{ t.stop(); }catch(e){} });
          previewStreamRef.current = null;
        }
        setPreviewActive(false);
        if (debugVideoRef.current) { try { debugVideoRef.current.srcObject = null; } catch (e) {} }
      } catch (e) {}
      (async () => {
        try {
          if (!activeScanner) return;
          // If using Html5Qrcode instance, stop it properly
          if (!usingScannerUI && typeof activeScanner.stop === 'function') {
            try { await activeScanner.stop(); } catch (e) {}
            try { activeScanner.clear(); } catch (e) {}
          }
          // If using scanner UI, it exposes clear
          if (usingScannerUI) {
            try { activeScanner.clear(); } catch (e) {}
          }
        } catch (e) {}
      })();
    };
  }, [isCameraVisible]);

  // --- Render ---
// ... (keep all your logic above)

  return (
    React.createElement('div', { style: { padding: 20 } },
      React.createElement('h2', { style: { marginTop: 0 } }, `My Attendance ${teacherName ? `– ${teacherName}` : ''}`),

      // Banner when no userId is available
      !userId && React.createElement('div', { style: { padding:10, backgroundColor:'#fff3fb', border:'1px solid #ffd6ea', color:'#6f0f3a', borderRadius:6, marginBottom:12, textAlign:'center' } },
        React.createElement('div', null, 'No user selected. Open this page with a teacher id in the URL (e.g. ?userId=6) or log in.'),
        React.createElement('div', { style: { marginTop:8 } }, React.createElement('button', { onClick: ()=> { const id = prompt('Enter test userId (e.g. 6)'); if (id) { setUserId(Number(id)); } }, style: { padding:'6px 10px', borderRadius:6, border:'1px solid #ddd', background:'#fff' } }, 'Use test user id'))
      ),

      // --- 1. FORCE GPS BUTTON (If stuck) ---
      !coords && !errorMessage && React.createElement('div', { style: { marginBottom: 15, textAlign: 'center' } },
        React.createElement('p', { style: { color: '#666' } }, "Waiting for location..."),
        React.createElement('button', { 
          onClick: startLocationTracking,
          style: { padding: '8px 12px', background: '#007bff', color: '#fff', border: 'none', borderRadius: 4 } 
        }, "Request GPS Permission")
      ),

      // --- 2. QR SCAN BUTTON ---
      React.createElement('div', { style: { display: 'flex', justifyContent: 'center', marginBottom: 10 } },
        React.createElement('button', { 
          onClick: openScannerWithPermission, 
          disabled: cameraPermission === 'denied', 
          title: cameraPermission === 'denied' ? 'Camera blocked' : 'Scan QR', 
          style: { padding: '8px 12px', borderRadius: 6, border: 'none', background: cameraPermission === 'denied' ? '#888' : '#198754', color: '#fff' } 
        }, 'Scan QR')
      ),

      // --- 3. GPS INFO (DEBUG TEXT) ---
      // MODIFIED: If coords exist, show data. If not, show nothing (handled by the button above)
      coords && React.createElement('div', { style: { marginBottom: 8, textAlign: 'center', color: '#333', padding: 8, backgroundColor: '#e9ecef', borderRadius: 4 } },
        `GPS: ${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)} (Acc: ${coords.accuracy?.toFixed(1)}m)${coords.altitude != null ? ` (Alt: ${coords.altitude.toFixed(1)}m)` : ' (Alt: N/A)'}`,
        React.createElement('div', null, `Nearest Room: ${getNearestRoomLabel(coords).name} | Detected Floor: ${getNearestRoomLabel(coords).floor}`)
      ),

      // --- 4. ERROR MESSAGES ---
      errorMessage && React.createElement('div', { style: { padding: 10, backgroundColor: '#f8d7da', color: '#721c24', borderRadius: 5, margin: '10px 0', textAlign: 'center', border: '1px solid #f5c6cb' } }, errorMessage),
      
      // ... (Rest of your UI: renderWrongFloorMessage, nextSchedule, buttons, list)
      renderWrongFloorMessage(),

      isOutOfRange && currentRoomObj && React.createElement('div', { style: { padding: 10, backgroundColor: '#fff3cd', color: '#856404', borderRadius: 5, margin: '10px 0', textAlign: 'center', border: '1px solid #ffeeba' } }, `You are out of range for the active class (${currentDist ? Math.round(currentDist) : 'N/A'}m away). Move closer to room '${currentRoomObj.room_name}'.`),

      // ... (Keep the rest of your render exactly as it was)
      nextSchedule && React.createElement('div', { style: { textAlign: 'center', marginBottom: 8 } }, 
        `Next class: ${nextSchedule.subject_code} at ${formatTime12(nextSchedule.start_time)} — ${nextSecondsLeft != null ? `Starts in ${nextCountdownStr()}` : ''}`
      ),

      React.createElement('div', { style: { margin: '16px 0', display: 'flex', justifyContent: 'center', gap: 8 } },
        React.createElement('button', { 
          onClick: () => handleCheckNow(null), 
          disabled: !actionAllowed || isOutOfRange, 
          style: Object.assign({ padding: '10px 14px', borderRadius: 6, border: 'none' }, (actionAllowed && !isOutOfRange) ? { background: '#198754', color: '#fff' } : { background: '#ccc', color: '#666' }) 
        }, currentAction ? `Do ${currentAction.replace('-', ' ')}` : 'No Active Schedule'),
        
        !actionAllowed && allowAt && React.createElement('div', { style: { alignSelf: 'center', color: '#666' } }, `Allowed at: ${new Date(allowAt).toLocaleTimeString()}`)
      ),

      React.createElement('div', { style: { display: 'flex', gap: 8, justifyContent: 'center', marginBottom: 12 } }, 
        ['today', 'past', 'future'].map(mode => (
          React.createElement('button', { 
            key: mode, 
            onClick: () => setFilterMode(mode), 
            style: Object.assign({ padding: '6px 10px', borderRadius: 6, border: '1px solid #ddd', background: '#fff' }, filterMode === mode ? { background: '#198754', color: '#fff' } : {}) 
          }, mode.charAt(0).toUpperCase() + mode.slice(1))
        ))
      ),

      React.createElement('div', null, filteredRecords.length > 0 ? filteredRecords.map(item => (
        React.createElement('div', { key: item.attendance_id || `${item.schedule_id}-${item.date}`, style: { padding: 12, borderRadius: 6, background: '#fff', marginBottom: 8, boxShadow: '0 1px 2px rgba(0,0,0,0.05)' } },
          React.createElement('div', { style: { fontWeight: 600, marginBottom: 6 } }, `${item.date} (${item.day_of_week || ''})`),
          React.createElement('div', null, React.createElement('span', { style: { fontWeight: 600 } }, 'Class:'), ` ${item.subject_code || ''} - ${item.section_name || ''}`),
          React.createElement('div', null, React.createElement('span', { style: { fontWeight: 600 } }, 'Time:'), ` ${formatTime12(item.start_time)} - ${formatTime12(item.end_time)}`),
          React.createElement('div', null, React.createElement('span', { style: { fontWeight: 600 } }, 'Room:'), ` ${item.room_name || ''}`),
          React.createElement('div', null, React.createElement('span', { style: { fontWeight: 600 } }, 'Check In:'), ` ${getFlagLabel(item.flag_in_id)}`),
          React.createElement('div', null, React.createElement('span', { style: { fontWeight: 600 } }, 'Mid Check:'), ` ${getFlagLabel(item.flag_check_id)}`),
          React.createElement('div', null, React.createElement('span', { style: { fontWeight: 600 } }, 'Check Out:'), ` ${getFlagLabel(item.flag_out_id)}`)
        )
      )) : React.createElement('div', { style: { textAlign: 'center', color: '#666' } }, 'No records for this filter.')),

      React.createElement(Modal, { show: isCameraVisible, title: 'Scan QR Code', onClose: () => setIsCameraVisible(false) },
        React.createElement('div', { style: { position: 'relative', minWidth: 300, minHeight: 300 } },
          // Debug preview (shows small video feed if getUserMedia succeeded) — helps diagnose permission/device issues
          previewActive && React.createElement('div', { style: { marginBottom: 8, textAlign: 'center' } },
            React.createElement('video', { ref: debugVideoRef, autoPlay: true, playsInline: true, muted: true, id: 'debug-camera-preview', style: { width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 6 } })
          ),
          React.createElement('div', { id: 'qr-scanner-container', style: { width: '100%', height: '100%' } }),
          React.createElement('div', { style: { position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', width: 250, height: 250, border: '2px solid #00FF00', pointerEvents: 'none', borderRadius: 6 } })
        )
      )
    )
  );
}