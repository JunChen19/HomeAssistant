param(
 [Parameter(Mandatory=$true)][string]$Jdk,
 [Parameter(Mandatory=$true)][string]$BuildTools,
 [Parameter(Mandatory=$true)][string]$Platform,
 [switch]$Haos
)
$ErrorActionPreference='Stop'
$env:JAVA_HOME=$Jdk
$env:Path="$Jdk\bin;$env:Path"
$project=Split-Path $PSScriptRoot -Parent
$out=Join-Path $env:TEMP ("nesthub-apk-"+[Guid]::NewGuid().ToString("N"))
$release=Join-Path $project 'release'
$androidNs='http://schemas.android.com/apk/res/android'
[xml]$manifest=Get-Content -LiteralPath "$PSScriptRoot\AndroidManifest.xml" -Raw
$version=$manifest.DocumentElement.GetAttribute('versionName',$androidNs)
$versionCode=[int]$manifest.DocumentElement.GetAttribute('versionCode',$androidNs)
if($version -notmatch '^\d+\.\d+\.\d+$' -or $versionCode -le 0){throw 'Invalid Android release version.'}
if($Haos -and !(Select-String -LiteralPath "$project\config.yaml" -SimpleMatch -Quiet ('version: "'+$version+'"'))){
 throw 'The HAOS and Android versions must match for a combined release.'
}
$keys=Join-Path $env:LOCALAPPDATA 'NestHubSigning'
foreach($folder in @($out,"$out\gen","$out\classes","$out\dex",$release,$keys)){[IO.Directory]::CreateDirectory($folder)|Out-Null}
function Checked([string]$exe,[array]$arguments){& $exe @arguments; if($LASTEXITCODE -ne 0){throw "Failed: $exe ($LASTEXITCODE)"}}
$androidJar=Join-Path $Platform 'android.jar'
# Use jar to preserve the forward-slash paths required by Android AssetManager.
Copy-Item -LiteralPath "$project\public" -Destination "$out\assets" -Recurse
& "$PSScriptRoot\prepare-offline-voice.ps1" -OutputDirectory $out
Checked "$BuildTools\aapt2.exe" @('compile','--dir',"$PSScriptRoot\res",'-o',"$out\res.zip")
Checked "$BuildTools\aapt2.exe" @('link','-o',"$out\base.apk",'-I',$androidJar,'--manifest',"$PSScriptRoot\AndroidManifest.xml",'--java',"$out\gen","$out\res.zip")
$sources=@(Get-ChildItem "$PSScriptRoot\src","$out\gen" -Recurse -Filter '*.java'|ForEach-Object FullName)
Checked "$Jdk\bin\javac.exe" (@('-encoding','UTF-8','-source','8','-target','8','-classpath',$androidJar,'-d',"$out\classes")+$sources)
Checked "$Jdk\bin\jar.exe" @('cf',"$out\classes.jar",'-C',"$out\classes",'.')
Checked "$Jdk\bin\java.exe" @('-cp',"$BuildTools\lib\d8.jar",'com.android.tools.r8.D8','--min-api','26','--lib',$androidJar,'--output',"$out\dex","$out\classes.jar")
Checked "$Jdk\bin\jar.exe" @('uf',"$out\base.apk",'-C',"$out\dex",'classes.dex','-C',$out,'assets','-C',$out,'lib')
Checked "$BuildTools\zipalign.exe" @('-P','16','-f','4',"$out\base.apk","$out\aligned.apk")
$keystore=Join-Path $keys 'nesthub.p12'
$vault=Join-Path $keys 'password.dpapi'
if(!(Test-Path -LiteralPath $vault)){
 if(Test-Path -LiteralPath $keystore){throw 'Restore the signing password before rebuilding.'}
 $bytes=New-Object byte[] 32
 $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
 $rng.GetBytes($bytes);$rng.Dispose()
 $secret=ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force
 ConvertFrom-SecureString $secret | Set-Content -LiteralPath $vault
}
$secure=ConvertTo-SecureString (Get-Content -LiteralPath $vault -Raw).Trim()
$env:NEST_SIGNING_PASS=([System.Net.NetworkCredential]::new('sign',$secure)).Password
try {
 if(!(Test-Path -LiteralPath $keystore)){
  Checked "$Jdk\bin\keytool.exe" @('-genkeypair','-keystore',$keystore,'-storetype','PKCS12','-alias','nesthub','-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=NestHub Home','-storepass:env','NEST_SIGNING_PASS')
 }
 $signed=Join-Path $out "NestHub-$version.apk"
 Checked "$Jdk\bin\java.exe" @('-jar',"$BuildTools\lib\apksigner.jar",'sign','--ks',$keystore,'--ks-key-alias','nesthub','--ks-pass','env:NEST_SIGNING_PASS','--v4-signing-enabled','false','--out',$signed,"$out\aligned.apk")
 Checked "$Jdk\bin\java.exe" @('-jar',"$BuildTools\lib\apksigner.jar",'verify','--verbose','--print-certs',$signed)
 Checked "$BuildTools\zipalign.exe" @('-P','16','-c','4',$signed)
}finally{Remove-Item Env:NEST_SIGNING_PASS -ErrorAction SilentlyContinue}

$hash=(Get-FileHash -LiteralPath $signed -Algorithm SHA256).Hash.ToLowerInvariant()
$metadata=[ordered]@{version=$version;versionCode=$versionCode;size=(Get-Item -LiteralPath $signed).Length;sha256=$hash}
if($metadata.size -gt 32MB){throw 'Android APK exceeds the 32 MiB update limit.'}
$manifestPath=Join-Path $release 'android-update.json'
$pendingPath=Join-Path $release ('android-update-'+[Guid]::NewGuid().ToString('N')+'.tmp')
Copy-Item -LiteralPath $signed -Destination $release
[IO.File]::WriteAllText($pendingPath,($metadata | ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
if(Test-Path -LiteralPath $manifestPath){[IO.File]::Replace($pendingPath,$manifestPath,[NullString]::Value)}
else{[IO.File]::Move($pendingPath,$manifestPath)}

if($Haos){
 $addon=Join-Path $out 'nesthub_monitor'
 [IO.Directory]::CreateDirectory("$addon\release") | Out-Null
 foreach($name in @('config.yaml','Dockerfile','.dockerignore','server.mjs','discovery.mjs','controls.mjs',
   'petkit.mjs','petkit-live.mjs','petkit-album.mjs','roborock.mjs','washer-history.mjs','device-tasks.mjs','xiaomi.mjs',
   'xiaomi-plug-usage.mjs','neakasa.mjs','voice.mjs','voice-deepseek.mjs','voice-learning.mjs','voice-actions.mjs',
   'voice-dialog.mjs','voice-feed.mjs','voice-guide.mjs','voice-mi.mjs','voice-pets.mjs','voice-rock.mjs',
   'haos-entrypoint.mjs','voice-component-retire.mjs','battery-alerts.mjs')){
  Copy-Item -LiteralPath (Join-Path $project $name) -Destination $addon
 }
 Copy-Item -LiteralPath "$project\public" -Destination "$addon\public" -Recurse
 Copy-Item -LiteralPath $signed,$manifestPath -Destination "$addon\release"
 $archive=Join-Path $out "NestHub-HAOS-$version.zip"
 Checked 'tar.exe' @('-a','-cf',$archive,'-C',$out,'nesthub_monitor')
 Copy-Item -LiteralPath $archive -Destination $release
}
Get-FileHash -LiteralPath (Join-Path $release "NestHub-$version.apk") -Algorithm SHA256
