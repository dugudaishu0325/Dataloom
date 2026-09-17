$body = '{"sessionId":"e29054","location":"test.js:1","message":"probe","data":{},"timestamp":0,"hypothesisId":"Z"}'
try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:7775/ingest/4103513f-d0c4-470c-aac6-c27d78450089' -UseBasicParsing -TimeoutSec 5 -Method POST -ContentType 'application/json' -Headers @{'X-Debug-Session-Id'='e29054'} -Body $body -ErrorAction Stop
  Write-Host 'STATUS:' $r.StatusCode
  Write-Host 'BODY:' $r.Content
} catch {
  Write-Host 'ERR:' $_.Exception.Message
  if ($_.Exception.Response) {
    $reader = [System.IO.StreamReader]::new($_.Exception.Response.GetResponseStream())
    Write-Host 'RESP:' $reader.ReadToEnd()
  }
}
