<#
.SYNOPSIS
  Adds the Run Report flyout button (report viewer) to tables in an exported
  Dynamics solution, keeping every existing ribbon customization.

.DESCRIPTION
  Merges the pieces in run-report-ribbon.xml into each table's existing
  <RibbonDiffXml> instead of replacing it, so buttons that are already there
  (other vendors' buttons, your own commands, hidden buttons) keep working.

  The script is safe to run again: it first removes any earlier copy of the
  Run Report pieces (ids starting with "rv." or "ReportViewerMenu.") and then
  adds the current ones. -Remove takes them out without adding them back.

  It writes a NEW file and never changes the input.

  Workflow:
    1. Make an unmanaged solution containing the tables you want the button on
       (add each table with no subcomponents: "Select objects" > none).
    2. Export it (unmanaged).
    3. Run this script on the exported zip.
    4. Import the new zip and publish all customizations.

  Needs the M3ReportViewer solution installed first (m3_reportmenu.js).

.PARAMETER Path
  The exported solution .zip, or a customizations.xml file.

.PARAMETER Tables
  Logical names of the tables to change (for example quote, salesorder).
  Default: every table in the file.

.PARAMETER OutFile
  Where to write the result. Default: next to the input, with
  "_RunReport" added to the name.

.PARAMETER Remove
  Remove the Run Report button from the tables instead of adding it.

.EXAMPLE
  .\Add-RunReportButton.ps1 -Path .\QuoteRibbon_1_0_0_0.zip

.EXAMPLE
  .\Add-RunReportButton.ps1 -Path .\Sales_1_0_0_0.zip -Tables quote,salesorder

.EXAMPLE
  .\Add-RunReportButton.ps1 -Path .\QuoteRibbon_1_0_0_0.zip -Remove
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Path,
  [string[]]$Tables,
  [string]$OutFile,
  [switch]$Remove
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Path = (Resolve-Path -LiteralPath $Path).ProviderPath
$isZip = [IO.Path]::GetExtension($Path) -ieq ".zip"
if (-not $OutFile) {
  $dir = [IO.Path]::GetDirectoryName($Path)
  $OutFile = Join-Path $dir ([IO.Path]::GetFileNameWithoutExtension($Path) + "_RunReport" + [IO.Path]::GetExtension($Path))
}
$OutFile = [IO.Path]::GetFullPath($OutFile)
if ($OutFile -ieq $Path) { throw "OutFile must be different from the input file." }

$templatePath = Join-Path $PSScriptRoot "run-report-ribbon.xml"
$templateText = [IO.File]::ReadAllText($templatePath)
$ourIds = '^(rv\.|ReportViewerMenu\.)'

# ---- read customizations.xml
function Read-Customizations {
  if (-not $isZip) { return [IO.File]::ReadAllText($Path) }
  $zip = [IO.Compression.ZipFile]::OpenRead($Path)
  try {
    $entry = $zip.Entries | Where-Object { $_.FullName -ieq "customizations.xml" } | Select-Object -First 1
    if (-not $entry) { throw "customizations.xml was not found in $Path. Is this an exported solution?" }
    $reader = New-Object IO.StreamReader($entry.Open(), [Text.Encoding]::UTF8)
    try { return $reader.ReadToEnd() } finally { $reader.Dispose() }
  } finally { $zip.Dispose() }
}

$doc = New-Object Xml.XmlDocument
$doc.PreserveWhitespace = $true
$doc.LoadXml((Read-Customizations))

# Child element order inside RibbonDiffXml / RuleDefinitions, as Dynamics exports it.
$ribbonOrder = @("CustomActions", "Templates", "CommandDefinitions", "RuleDefinitions", "LocLabels")
$rulesOrder = @("TabDisplayRules", "DisplayRules", "EnableRules")
$entityOrder = @("Name", "EntityInfo", "FormXml", "SavedQueries", "RibbonDiffXml")

function Get-Child([Xml.XmlElement]$parent, [string]$name, [string[]]$order) {
  $existing = $parent.SelectSingleNode($name)
  if ($existing) { return $existing }
  $el = $doc.CreateElement($name)
  # insert after the last sibling that comes before it in the export order
  $before = $order[0..([Array]::IndexOf($order, $name))]
  $anchor = $null
  foreach ($child in $parent.ChildNodes) {
    if ($child.NodeType -eq "Element" -and $before -contains $child.LocalName -and $child.LocalName -ne $name) { $anchor = $child }
  }
  if ($anchor) { [void]$parent.InsertAfter($el, $anchor) }
  elseif ($parent.FirstChild) { [void]$parent.InsertBefore($el, $parent.FirstChild) }
  else { [void]$parent.AppendChild($el) }
  if ($name -eq "Templates") {
    $t = $doc.CreateElement("RibbonTemplates"); $t.SetAttribute("Id", "Mscrm.Templates"); [void]$el.AppendChild($t)
  }
  return $el
}

function Remove-Ours([Xml.XmlElement]$container) {
  $n = 0
  foreach ($child in @($container.ChildNodes)) {
    if ($child.NodeType -ne "Element") { continue }
    $id = $child.GetAttribute("Id"); if (-not $id) { $id = $child.GetAttribute("HideActionId") }
    if ($id -match $ourIds) { [void]$container.RemoveChild($child); $n++ }
  }
  return $n
}

function Add-From([Xml.XmlElement]$source, [Xml.XmlElement]$target) {
  foreach ($child in $source.ChildNodes) {
    if ($child.NodeType -ne "Element") { continue }
    [void]$target.AppendChild($doc.ImportNode($child, $true))
  }
}

$entities = @($doc.SelectNodes("/ImportExportXml/Entities/Entity"))
if (-not $entities.Count) { throw "The file has no tables. Add the tables you want the button on to the solution (no subcomponents needed) and export it again." }

$changed = @()
foreach ($entity in $entities) {
  $info = $entity.SelectSingleNode("EntityInfo/entity")
  $logical = if ($info -and $info.GetAttribute("Name")) { $info.GetAttribute("Name") } else { $entity.SelectSingleNode("Name").InnerText }
  $logical = $logical.ToLowerInvariant()
  if ($Tables -and -not ($Tables | Where-Object { $_.ToLowerInvariant() -eq $logical })) { continue }

  $ribbon = Get-Child $entity "RibbonDiffXml" $entityOrder
  $actions = Get-Child $ribbon "CustomActions" $ribbonOrder
  [void](Get-Child $ribbon "Templates" $ribbonOrder)
  $commands = Get-Child $ribbon "CommandDefinitions" $ribbonOrder
  $rules = Get-Child $ribbon "RuleDefinitions" $ribbonOrder
  [void](Get-Child $rules "TabDisplayRules" $rulesOrder)
  [void](Get-Child $rules "DisplayRules" $rulesOrder)
  $enableRules = Get-Child $rules "EnableRules" $rulesOrder
  [void](Get-Child $ribbon "LocLabels" $ribbonOrder)

  $removed = (Remove-Ours $actions) + (Remove-Ours $commands) + (Remove-Ours $enableRules)

  if (-not $Remove) {
    $piece = New-Object Xml.XmlDocument
    $piece.LoadXml($templateText.Replace("{entity}", $logical))
    Add-From $piece.DocumentElement.SelectSingleNode("CustomActions") $actions
    Add-From $piece.DocumentElement.SelectSingleNode("CommandDefinitions") $commands
    Add-From $piece.DocumentElement.SelectSingleNode("EnableRules") $enableRules
    $what = if ($removed) { "updated" } else { "added" }
  } else {
    $what = if ($removed) { "removed" } else { "not present" }
  }
  $kept = @($actions.ChildNodes | Where-Object { $_.NodeType -eq "Element" -and ($_.GetAttribute("Id") + $_.GetAttribute("HideActionId")) -notmatch $ourIds }).Count
  Write-Host ("  {0,-24} Run Report {1}; {2} other custom action(s) kept" -f $logical, $what, $kept)
  $changed += $logical
}

if (-not $changed.Count) {
  $names = ($entities | ForEach-Object { $_.SelectSingleNode("Name").InnerText.ToLowerInvariant() }) -join ", "
  throw "None of the tables given with -Tables are in the file. Tables in the file: $names"
}

# ---- write the result
$settings = New-Object Xml.XmlWriterSettings
$settings.Encoding = New-Object Text.UTF8Encoding($false)
$settings.OmitXmlDeclaration = ($doc.FirstChild.NodeType -ne "XmlDeclaration")
$ms = New-Object IO.MemoryStream
$writer = [Xml.XmlWriter]::Create($ms, $settings)
$doc.Save($writer); $writer.Dispose()
$bytes = $ms.ToArray()

if ($isZip) {
  Copy-Item -LiteralPath $Path -Destination $OutFile -Force
  $zip = [IO.Compression.ZipFile]::Open($OutFile, [IO.Compression.ZipArchiveMode]::Update)
  try {
    $old = $zip.Entries | Where-Object { $_.FullName -ieq "customizations.xml" } | Select-Object -First 1
    $name = $old.FullName
    $old.Delete()
    $stream = $zip.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal).Open()
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
  } finally { $zip.Dispose() }
} else {
  [IO.File]::WriteAllBytes($OutFile, $bytes)
}

Write-Host ""
Write-Host "Wrote $OutFile"
if ($isZip) { Write-Host "Import it (Solutions > Import), then select Publish all customizations." }
