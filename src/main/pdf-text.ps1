# Cuenta las páginas de un PDF y lee su texto con Windows (Windows.Data.Pdf dibuja cada página y
# Windows.Media.Ocr la lee): sin programas adicionales y sin enviar nada. Lo usa context-read.js,
# que lo lanza con -EncodedCommand para no depender de la política de ejecución de scripts.
# Recibe los datos por variables de entorno:
#   CLAUDES_PDF        el PDF
#   CLAUDES_PDF_PAGES  hasta qué página se lee como mucho (0: solo se cuentan)
#   CLAUDES_PDF_START  la primera que se lee (0 es la primera del PDF) y…
#   CLAUDES_PDF_STEP   …de cuántas en cuántas (varios procesos pueden repartirse un PDF largo)
# Escribe, en UTF-8, { "total": n, "pages": ["texto de la primera que lee", ...] }. Si Windows no sabe leer
# en el idioma del usuario, «pages» queda vacío.
$ErrorActionPreference = 'Stop'
$Pdf = $env:CLAUDES_PDF
$Max = [int]$env:CLAUDES_PDF_PAGES
$Start = [int]$env:CLAUDES_PDF_START
$Step = [Math]::Max(1, [int]$env:CLAUDES_PDF_STEP)

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType = WindowsRuntime]

$extensions = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$asTaskOf = $extensions | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$asTaskAction = $extensions | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1

function Wait-Operation($operation, [Type]$type) {
  $task = $asTaskOf.MakeGenericMethod($type).Invoke($null, @($operation))
  [void]$task.Wait(15000)
  $task.Result
}
function Wait-Action($action) {
  $task = $asTaskAction.Invoke($null, @($action))
  [void]$task.Wait(15000)
}

$file = Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Pdf)) ([Windows.Storage.StorageFile])
$doc = Wait-Operation ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$texts = New-Object System.Collections.ArrayList
$engine = $null
if ($Max -gt 0) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if ($engine) {
  $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $options.DestinationWidth = [uint32]1600
  for ($i = $Start; $i -lt [Math]::Min($Max, $doc.PageCount); $i += $Step) {
    $text = ''
    try {
      $page = $doc.GetPage($i)
      $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      Wait-Action ($page.RenderToStreamAsync($stream, $options))
      $decoder = Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $result = Wait-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      $text = ($result.Lines | ForEach-Object { $_.Text }) -join "`n"
      $bitmap.Dispose()
      $stream.Dispose()
      $page.Dispose()
    } catch { }
    [void]$texts.Add([string]$text)
  }
}
$json = ConvertTo-Json -Compress -InputObject @{ total = [int]$doc.PageCount; pages = @($texts) }
$out = [Console]::OpenStandardOutput()
$bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
$out.Write($bytes, 0, $bytes.Length)
$out.Flush()
