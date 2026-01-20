<?php
// server-php/api/locations.php

global $mysqli;

$request_method = $_SERVER['REQUEST_METHOD'];
$input = get_input();

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$parts = explode('/', $path);
$api_prefix_key = array_search('api', $parts);

$endpoint = $parts[$api_prefix_key + 1] ?? null;
$param1 = $parts[$api_prefix_key + 2] ?? null;
$param2 = $parts[$api_prefix_key + 3] ?? null;
$param3 = $parts[$api_prefix_key + 4] ?? null;

switch ($endpoint) {
    case 'buildings':
        if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT building_id, building_name, location_description FROM tbl_buildings ORDER BY building_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            $stmt = $mysqli->prepare("INSERT INTO tbl_buildings (building_name, location_description) VALUES (?, ?)");
            $stmt->bind_param("ss", $input['building_name'], $input['location_description']);
            $stmt->execute();
            json_response(['building_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'floors':
         if ($request_method === 'GET') {
            $result = $mysqli->query("SELECT f.floor_id, f.floor_name, f.baseline_altitude, f.floor_meter_vertical, b.building_id, b.building_name FROM tbl_floors f JOIN tbl_buildings b ON f.building_id = b.building_id ORDER BY b.building_name, f.floor_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST') {
            $stmt = $mysqli->prepare("INSERT INTO tbl_floors (building_id, floor_name, baseline_altitude, floor_meter_vertical) VALUES (?, ?, ?, ?)");
            $stmt->bind_param("isdd", $input['building_id'], $input['floor_name'], $input['baseline_altitude'], $input['floor_meter_vertical']);
            $stmt->execute();
            json_response(['floor_id' => $stmt->insert_id] + $input, 201);
        }
        break;

    case 'rooms':
        if ($request_method === 'GET' && !$param1) {
            $result = $mysqli->query("SELECT r.room_id, r.room_name, r.latitude, r.longitude, r.radius, r.qr_token, r.qr_token_active, b.building_id, b.building_name, f.floor_id, f.floor_name, f.baseline_altitude FROM tbl_rooms r JOIN tbl_buildings b ON r.building_id = b.building_id JOIN tbl_floors f ON r.floor_id = f.floor_id ORDER BY b.building_name, f.floor_name, r.room_name");
            json_response($result->fetch_all(MYSQLI_ASSOC));
        } elseif ($request_method === 'POST' && !$param1) {
            $token = generate_random_token();
            $stmt = $mysqli->prepare("INSERT INTO tbl_rooms (building_id, floor_id, latitude, longitude, radius, room_name, qr_token, qr_token_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)");
            // types: building_id (i), floor_id (i), latitude (d), longitude (d), radius (d), room_name (s), token (s)
            $stmt->bind_param("iidddss", $input['building_id'], $input['floor_id'], $input['latitude'], $input['longitude'], $input['radius'], $input['room_name'], $token);
            $stmt->execute();
            json_response(['room_id' => $stmt->insert_id, 'qr_token' => $token, 'qr_token_active' => 1] + $input, 201);
        } elseif ($request_method === 'GET' && $param1 === 'qr' && $param2) {
             $stmt = $mysqli->prepare("SELECT r.room_id, r.room_name, r.latitude, r.longitude, r.radius, r.qr_token_active, b.building_id, b.building_name, f.floor_id, f.floor_name, f.baseline_altitude FROM tbl_rooms r JOIN tbl_buildings b ON r.building_id = b.building_id JOIN tbl_floors f ON r.floor_id = f.floor_id WHERE r.qr_token = ? LIMIT 1");
            $stmt->bind_param("s", $param2);
            $stmt->execute();
            $room = $stmt->get_result()->fetch_assoc();
            if (!$room) json_response(['error' => 'room_not_found'], 404);
            if (!$room['qr_token_active']) json_response(['error' => 'qr_disabled'], 403);
            json_response($room);
        } elseif ($request_method === 'GET' && is_numeric($param1)) {
            $stmt = $mysqli->prepare("SELECT r.room_id, r.room_name, r.latitude, r.longitude, r.radius, r.qr_token, r.qr_token_active, b.building_id, b.building_name, f.floor_id, f.floor_name, f.baseline_altitude FROM tbl_rooms r JOIN tbl_buildings b ON r.building_id = b.building_id JOIN tbl_floors f ON r.floor_id = f.floor_id WHERE r.room_id = ? LIMIT 1");
            $stmt->bind_param("i", $param1);
            $stmt->execute();
            $room = $stmt->get_result()->fetch_assoc();
            if (!$room) json_response(['error' => 'room_not_found'], 404);
            json_response($room);
        } elseif ($request_method === 'POST' && is_numeric($param1) && $param2 === 'qr' && $param3 === 'regenerate') {
            $newToken = generate_random_token();
            $stmt = $mysqli->prepare("UPDATE tbl_rooms SET qr_token = ?, qr_token_active = 1 WHERE room_id = ?");
            $stmt->bind_param("si", $newToken, $param1);
            $stmt->execute();
            json_response(['ok' => true, 'room_id' => (int)$param1, 'qr_token' => $newToken, 'qr_token_active' => 1]);
        }  elseif ($request_method === 'POST' && is_numeric($param1) && $param2 === 'qr' && $param3 === 'toggle-active') {
            $active = isset($input['active']) && $input['active'] ? 1 : 0;
            $stmt = $mysqli->prepare("UPDATE tbl_rooms SET qr_token_active = ? WHERE room_id = ?");
            $stmt->bind_param("ii", $active, $param1);
            $stmt->execute();
            json_response(['ok' => true, 'room_id' => (int)$param1, 'qr_token_active' => $active]);
        }
        break;

    default:
        json_response(['error' => 'Endpoint not found in locations API file.'], 404);
        break;
}
