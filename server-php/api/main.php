<?php
// server-php/api/main.php

// No need to include db/helpers again, index.php does it.
global $mysqli;

// make JWT class available from vendor
use Firebase\JWT\JWT;

$request_method = $_SERVER['REQUEST_METHOD'];
$input = get_input();

// The router in index.php has already identified the endpoint root.
// We can use the full path to distinguish between similar endpoints if needed.
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$parts = explode('/', $path);
$api_prefix_key = array_search('api', $parts);
$endpoint = $parts[$api_prefix_key + 1] ?? null;


switch ($endpoint) {
    case 'login':
        if ($request_method === 'POST') {
            try {
                $email = $input['email'] ?? null;
                $password = $input['password'] ?? null;
                if (!$email || !$password) {
                    json_response(['error' => 'Missing email or password'], 400);
                }

                $stmt = $mysqli->prepare("SELECT user_id, role_id, first_name, last_name, email, password_hash FROM tbl_users WHERE email = ? LIMIT 1");
                $stmt->bind_param("s", $email);
                $stmt->execute();
                $result = $stmt->get_result();
                $user = $result->fetch_assoc();

                if (!$user || !password_verify($password, $user['password_hash'])) {
                    json_response(['error' => 'Invalid email or password'], 401);
                }

                $sec = [];
                if (file_exists(__DIR__ . '/../config/security.php')) $sec = require __DIR__ . '/../config/security.php';
                $secret_key = $sec['jwt_secret'] ?? 'your-secret-key';
                $payload = [
                    'user_id' => $user['user_id'],
                    'email' => $user['email'],
                    'role_id' => $user['role_id'],
                    'iat' => time(),
                    'exp' => time() + (60 * 60 * 2) // 2 hours
                ];
                $token = JWT::encode($payload, $secret_key, 'HS256');

                json_response([
                    'token' => $token,
                    'user' => [
                        'user_id' => $user['user_id'],
                        'first_name' => $user['first_name'],
                        'last_name' => $user['last_name'],
                        'email' => $user['email'],
                        'role_id' => $user['role_id'],
                    ]
                ]);
            } catch (Throwable $e) {
                // Catch any error (including from JWT encode) and return a proper JSON response
                json_response(['error' => 'An internal server error occurred during login.', 'details' => $e->getMessage()], 500);
            }
        }
        break;

    case 'users':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT u.user_id, u.first_name, u.last_name, u.email, u.contact_no, r.role_name, u.status FROM tbl_users u JOIN tbl_roles r ON u.role_id = r.role_id ORDER BY u.user_id DESC");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            $password_hash = password_hash($input['password'], PASSWORD_BCRYPT);
            $stmt = $mysqli->prepare("INSERT INTO tbl_users (role_id, first_name, last_name, email, password_hash, contact_no) VALUES (?, ?, ?, ?, ?, ?)");
            $stmt->bind_param("isssss", $input['role_id'], $input['first_name'], $input['last_name'], $input['email'], $password_hash, $input['contact_no']);
            $stmt->execute();
            json_response(['user_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'roles':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT role_id, role_name FROM tbl_roles ORDER BY role_id");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        }
        break;
    
    case 'teachers':
         if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT user_id, first_name, last_name FROM tbl_users WHERE role_id = 5 AND status = 1 ORDER BY last_name, first_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        }
        break;

    case 'deans':
         if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT user_id, first_name, last_name FROM tbl_users WHERE role_id = 2 AND status = 1 ORDER BY last_name, first_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        }
        break;

    case 'sessions':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT session_id, session_name FROM tbl_sessions ORDER BY session_id");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        }
        break;

    case 'offerings':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT so.offering_id, s.subject_code, s.subject_name, sec.section_name FROM tbl_subject_offerings so JOIN tbl_subject s ON so.subject_id = s.subject_id JOIN tbl_sections sec ON so.section_id = sec.section_id ORDER BY s.subject_code, sec.section_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        }
        break;

    case 'class-schedules':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT cs.schedule_id, cs.room_id, cs.offering_id, cs.day_of_week, cs.start_time, cs.end_time, r.room_name, s.subject_code, s.subject_name, sec.section_name FROM tbl_class_schedules cs JOIN tbl_rooms r ON cs.room_id = r.room_id JOIN tbl_subject_offerings so ON cs.offering_id = so.offering_id JOIN tbl_subject s ON so.subject_id = s.subject_id JOIN tbl_sections sec ON so.section_id = sec.section_id ORDER BY cs.day_of_week, cs.start_time");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            $stmt = $mysqli->prepare("INSERT INTO tbl_class_schedules (room_id, offering_id, day_of_week, start_time, end_time) VALUES (?, ?, ?, ?, ?)");
            $stmt->bind_param("iisss", $input['room_id'], $input['offering_id'], $input['day_of_week'], $input['start_time'], $input['end_time']);
            $stmt->execute();
            // Attempt to generate attendance for the upcoming week immediately.
            // We include attendance.php but prevent its routing from auto-responding by setting the guard.
            try {
                $GLOBALS['SKIP_ATTENDANCE_ROUTING'] = true;
                require_once __DIR__ . '/attendance.php';
                if (function_exists('generateAttendanceWeek')) {
                    // Generate for the default window (next 7 days)
                    try { $genResult = generateAttendanceWeek(null, null); } catch (Exception $e) { /* ignore generation errors */ }
                }
            } catch (Throwable $e) {
                // ignore any errors from inclusion/generation to avoid breaking the primary API call
            }

            json_response(['schedule_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'departments':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT dept_id, dean_id, dept_name FROM tbl_departments ORDER BY dept_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            // Validate dean_id when creating a department
            $deanIdProvided = isset($input['dean_id']) && $input['dean_id'] !== '' && $input['dean_id'] !== null;
            if (!$deanIdProvided) {
                // The database schema requires dean_id to be provided (NOT NULL + FK). Return a clear error.
                json_response(['error' => 'missing_dean_id', 'message' => 'dean_id is required and must reference an existing user'], 400);
            }
            $deanId = (int)$input['dean_id'];
            // Check user exists
            $u = $mysqli->prepare("SELECT user_id FROM tbl_users WHERE user_id = ? LIMIT 1");
            $u->bind_param("i", $deanId);
            $u->execute();
            $urow = $u->get_result()->fetch_assoc();
            if (!$urow) {
                json_response(['error' => 'invalid_dean_id', 'message' => 'Selected dean user does not exist'], 400);
            }
            $stmt = $mysqli->prepare("INSERT INTO tbl_departments (dept_name, dean_id) VALUES (?, ?)");
            $stmt->bind_param("si", $input['dept_name'], $deanId);
            if (!$stmt) {
                json_response(['error' => 'prepare_failed', 'sql_error' => $mysqli->error], 500);
            }
            if (!$stmt->execute()) {
                // Provide friendly error for FK issues or other DB errors
                json_response(['error' => 'db_insert_failed', 'message' => $stmt->error], 500);
            }
            json_response(['dept_id' => $stmt->insert_id] + $input, 201);
        }
        break;
        
    case 'programs':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT p.program_id, p.head_id, p.dept_id, p.program_name, d.dept_name FROM tbl_programs p JOIN tbl_departments d ON p.dept_id = d.dept_id ORDER BY d.dept_name, p.program_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            // Validate required foreign keys to avoid DB FK errors
            if (!isset($input['dept_id']) || $input['dept_id'] === '' || !is_numeric($input['dept_id'])) {
                json_response(['error' => 'missing_dept_id', 'message' => 'dept_id is required and must reference an existing department'], 400);
            }
            if (!isset($input['head_id']) || $input['head_id'] === '' || !is_numeric($input['head_id'])) {
                json_response(['error' => 'missing_head_id', 'message' => 'head_id is required and must reference an existing user'], 400);
            }
            $deptId = (int)$input['dept_id'];
            $headId = (int)$input['head_id'];

            // Check department exists
            $dstmt = $mysqli->prepare("SELECT dept_id FROM tbl_departments WHERE dept_id = ? LIMIT 1");
            $dstmt->bind_param("i", $deptId);
            $dstmt->execute();
            $drow = $dstmt->get_result()->fetch_assoc();
            if (!$drow) {
                json_response(['error' => 'invalid_dept_id', 'message' => 'Selected department does not exist'], 400);
            }

            // Check head user exists
            $ustmt = $mysqli->prepare("SELECT user_id FROM tbl_users WHERE user_id = ? LIMIT 1");
            $ustmt->bind_param("i", $headId);
            $ustmt->execute();
            $urow = $ustmt->get_result()->fetch_assoc();
            if (!$urow) {
                json_response(['error' => 'invalid_head_id', 'message' => 'Selected head user does not exist'], 400);
            }

            $stmt = $mysqli->prepare("INSERT INTO tbl_programs (program_name, dept_id, head_id) VALUES (?, ?, ?)");
            if (!$stmt) {
                json_response(['error' => 'prepare_failed', 'sql_error' => $mysqli->error], 500);
            }
            $stmt->bind_param("sii", $input['program_name'], $deptId, $headId);
            if (!$stmt->execute()) {
                json_response(['error' => 'db_insert_failed', 'message' => $stmt->error], 500);
            }
            json_response(['program_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'sections':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT sec.section_id, sec.program_id, sec.section_name, p.program_name FROM tbl_sections sec JOIN tbl_programs p ON sec.program_id = p.program_id ORDER BY p.program_name, sec.section_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            // Validate program_id and year_id
            if (!isset($input['program_id']) || $input['program_id'] === '' || !is_numeric($input['program_id'])) {
                json_response(['error' => 'missing_program_id', 'message' => 'program_id is required and must reference an existing program'], 400);
            }
            if (!isset($input['year_id']) || $input['year_id'] === '' || !is_numeric($input['year_id'])) {
                json_response(['error' => 'missing_year_id', 'message' => 'year_id is required and must reference an existing year level'], 400);
            }
            $programId = (int)$input['program_id'];
            $yearId = (int)$input['year_id'];

            // Check program exists
            $pstmt = $mysqli->prepare("SELECT program_id FROM tbl_programs WHERE program_id = ? LIMIT 1");
            $pstmt->bind_param("i", $programId);
            $pstmt->execute();
            $prow = $pstmt->get_result()->fetch_assoc();
            if (!$prow) json_response(['error' => 'invalid_program_id', 'message' => 'Selected program does not exist'], 400);

            // Check year level exists
            $ystmt = $mysqli->prepare("SELECT year_id FROM tbl_year_level WHERE year_id = ? LIMIT 1");
            $ystmt->bind_param("i", $yearId);
            $ystmt->execute();
            $yrow = $ystmt->get_result()->fetch_assoc();
            if (!$yrow) json_response(['error' => 'invalid_year_id', 'message' => 'Selected year level does not exist'], 400);

            $stmt = $mysqli->prepare("INSERT INTO tbl_sections (program_id, year_id, section_name) VALUES (?, ?, ?)");
            if (!$stmt) json_response(['error' => 'prepare_failed', 'sql_error' => $mysqli->error], 500);
            $stmt->bind_param("iis", $programId, $yearId, $input['section_name']);
            if (!$stmt->execute()) json_response(['error' => 'db_insert_failed', 'message' => $stmt->error], 500);
            json_response(['section_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'semesters':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT semester_id, session_id, term, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date FROM tbl_semesters ORDER BY start_date DESC");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            // Validate required fields
            if (!isset($input['session_id']) || $input['session_id'] === '' || !is_numeric($input['session_id'])) {
                json_response(['error' => 'missing_session_id', 'message' => 'session_id is required and must reference an existing session'], 400);
            }
            if (!isset($input['term']) || $input['term'] === '') {
                json_response(['error' => 'missing_term', 'message' => 'term is required'], 400);
            }
            $sessionId = (int)$input['session_id'];

            // Check session exists
            $sstmt = $mysqli->prepare("SELECT session_id FROM tbl_sessions WHERE session_id = ? LIMIT 1");
            $sstmt->bind_param("i", $sessionId);
            $sstmt->execute();
            $srow = $sstmt->get_result()->fetch_assoc();
            if (!$srow) {
                json_response(['error' => 'invalid_session_id', 'message' => 'Selected session does not exist'], 400);
            }

            $stmt = $mysqli->prepare("INSERT INTO tbl_semesters (session_id, term, start_date, end_date) VALUES (?, ?, ?, ?)");
            if (!$stmt) json_response(['error' => 'prepare_failed', 'sql_error' => $mysqli->error], 500);
            $stmt->bind_param("isss", $sessionId, $input['term'], $input['start_date'], $input['end_date']);
            if (!$stmt->execute()) json_response(['error' => 'db_insert_failed', 'message' => $stmt->error], 500);
            json_response(['semester_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'subjects':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT subject_id, program_id, subject_code, subject_name FROM tbl_subject ORDER BY subject_code");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            $stmt = $mysqli->prepare("INSERT INTO tbl_subject (program_id, subject_code, subject_name) VALUES (?, ?, ?)");
            $stmt->bind_param("iss", $input['program_id'], $input['subject_code'], $input['subject_name']);
            $stmt->execute();
            json_response(['subject_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'subject-offerings':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT so.offering_id, so.semester_id, so.section_id, so.subject_id, so.user_id, s.subject_code, s.subject_name, sec.section_name, sem.term FROM tbl_subject_offerings so JOIN tbl_subject s ON so.subject_id = s.subject_id JOIN tbl_sections sec ON so.section_id = sec.section_id JOIN tbl_semesters sem ON so.semester_id = sem.semester_id ORDER BY sem.start_date DESC, s.subject_code");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            $stmt = $mysqli->prepare("INSERT INTO tbl_subject_offerings (semester_id, section_id, subject_id, user_id) VALUES (?, ?, ?, ?)");
            $stmt->bind_param("iiii", $input['semester_id'], $input['section_id'], $input['subject_id'], $input['user_id']);
            $stmt->execute();
            json_response(['offering_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'year-levels':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT year_id, level FROM tbl_year_level ORDER BY year_id");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        }
        break;

    default:
        // This case should ideally not be reached if the main index.php router is correct
        json_response(['error' => 'Endpoint not found in main API file.'], 404);
        break;
}

