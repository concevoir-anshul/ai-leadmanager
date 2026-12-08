<?php
/**
 * LeadPilot PHP bridge for shared hosting where Apache can't proxy (no mod_proxy).
 * Copy this file and the .htaccess next to it into the domain's document root.
 * Every request is forwarded to the Node.js app running on 127.0.0.1:PORT.
 */
$APP = 'http://127.0.0.1:3747';

$uri = $_SERVER['REQUEST_URI'] ?? '/';
$path = parse_url($uri, PHP_URL_PATH) ?: '/';

// Live-update streams would tie up a PHP worker for minutes. Answer 204 so the
// browser switches to its polling fallback instead.
if ($path === '/api/events') {
    http_response_code(204);
    exit;
}

// Collect request headers (works on PHP-FPM, LSAPI and CGI).
$incoming = function_exists('getallheaders') ? getallheaders() : [];
if (!$incoming) {
    foreach ($_SERVER as $k => $v) {
        if (strpos($k, 'HTTP_') === 0) {
            $incoming[str_replace(' ', '-', ucwords(strtolower(str_replace('_', ' ', substr($k, 5)))))] = $v;
        }
    }
    if (isset($_SERVER['CONTENT_TYPE'])) $incoming['Content-Type'] = $_SERVER['CONTENT_TYPE'];
}
$skip = ['host', 'connection', 'content-length', 'accept-encoding', 'expect', 'transfer-encoding',
         'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host'];
$headers = [];
foreach ($incoming as $name => $value) {
    if (!in_array(strtolower($name), $skip, true)) $headers[] = "$name: $value";
}
$https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['SERVER_PORT'] ?? '') == 443);
$headers[] = 'X-Forwarded-For: ' . ($_SERVER['REMOTE_ADDR'] ?? '');
$headers[] = 'X-Forwarded-Proto: ' . ($https ? 'https' : 'http');
$headers[] = 'X-Forwarded-Host: ' . ($_SERVER['HTTP_HOST'] ?? '');
$headers[] = 'Expect:'; // stop curl sending "Expect: 100-continue"

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$ch = curl_init($APP . $uri);
curl_setopt_array($ch, [
    CURLOPT_CUSTOMREQUEST => $method,
    CURLOPT_HTTPHEADER => $headers,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HEADER => true,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_CONNECTTIMEOUT => 5,
    CURLOPT_TIMEOUT => 120,
]);
if (!in_array($method, ['GET', 'HEAD'], true)) {
    curl_setopt($ch, CURLOPT_POSTFIELDS, file_get_contents('php://input'));
}
if ($method === 'HEAD') curl_setopt($ch, CURLOPT_NOBODY, true);

$response = curl_exec($ch);
if ($response === false) {
    http_response_code(502);
    header('Content-Type: text/plain; charset=utf-8');
    echo "LeadPilot isn't running right now (" . curl_error($ch) . ").\n"
       . "It restarts automatically within a minute if the keep-alive cron job is set up.";
    exit;
}
$status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
$headerSize = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
curl_close($ch);

http_response_code($status);
$drop = ['transfer-encoding', 'connection', 'content-length', 'keep-alive'];
foreach (explode("\r\n", substr($response, 0, $headerSize)) as $line) {
    if (strpos($line, ':') === false) continue; // status lines
    [$name] = explode(':', $line, 2);
    if (in_array(strtolower(trim($name)), $drop, true)) continue;
    header($line, false); // false keeps multiple Set-Cookie headers
}
echo substr($response, $headerSize);
