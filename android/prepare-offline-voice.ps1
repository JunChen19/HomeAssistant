param([Parameter(Mandatory=$true)][string]$OutputDirectory)

$ErrorActionPreference='Stop'
$cache=Join-Path $env:LOCALAPPDATA 'NestHubBuild\voice-dependencies'
[IO.Directory]::CreateDirectory($cache)|Out-Null

function Get-VoiceArchive([string]$name,[string]$tag,[string]$assetId,[string]$sha256){
 $path=Join-Path $cache $name
 if((Test-Path -LiteralPath $path) -and (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -eq $sha256){return $path}
 $pending=Join-Path $cache ('.'+[Guid]::NewGuid().ToString('N')+'.download')
 $sources=@("https://github.com/k2-fsa/sherpa-ncnn/releases/download/$tag/$name",
             "https://api.github.com/repos/k2-fsa/sherpa-ncnn/releases/assets/$assetId")
 try{
  foreach($source in $sources){
   & curl.exe --fail --silent --show-error --location --connect-timeout 15 --max-time 100 --header 'Accept: application/octet-stream' --output $pending $source
   if($LASTEXITCODE -eq 0 -and (Get-FileHash -LiteralPath $pending -Algorithm SHA256).Hash -eq $sha256){
    [IO.File]::Move($pending,$path,$true)
    return $path
   }
  }
  throw "Could not download and verify $name (SHA-256 $sha256)."
 }finally{if(Test-Path -LiteralPath $pending){Remove-Item -LiteralPath $pending -Force}}
}

$runtime=Get-VoiceArchive 'sherpa-ncnn-v2.1.15-android.tar.bz2' 'v2.1.15' '293762348' '7fbdb6f8bb1f8ec092467ed61d9ec85c01f060d125ccf632ef9d7ec5816d4a65'
$modelName='sherpa-ncnn-streaming-zipformer-zh-14M-2023-02-23'
$model=Get-VoiceArchive "$modelName.tar.bz2" 'models' '154794736' 'b12f7af0ee53b9ec7089579349b8536d03ec0b4a0e1f4d8ea26be14c395e597f'
$stage=Join-Path $OutputDirectory 'voice-dependencies'
$assets=Join-Path $OutputDirectory 'assets\voice-model'
foreach($directory in @($stage,$assets)){[IO.Directory]::CreateDirectory($directory)|Out-Null}
foreach($archive in @($runtime,$model)){
 & tar.exe -xf $archive -C $stage
 if($LASTEXITCODE -ne 0){throw "Could not extract $archive."}
}

$nativeRoot=Join-Path $OutputDirectory 'lib'
foreach($abi in @('arm64-v8a','armeabi-v7a','x86_64','x86')){
 $abiDir=Join-Path $nativeRoot $abi
 [IO.Directory]::CreateDirectory($abiDir)|Out-Null
 foreach($library in @('libncnn.so','libsherpa-ncnn-jni.so')){
  Copy-Item -LiteralPath "$stage\jniLibs\$abi\$library" -Destination $abiDir
 }
}

# Most weights are 16-bit. Group the even and odd bytes so ZIP can compress
# each stream better. The app interleaves them again without changing a weight.
if(-not ('NestHubVoicePacking' -as [type])){
 Add-Type @'
using System;
using System.IO;

public static class NestHubVoicePacking {
    public static void Split(string source, string destination) {
        byte[] weights = File.ReadAllBytes(source);
        if (weights.Length % 2 != 0) throw new InvalidDataException("Voice weights have an odd byte count.");
        byte[] even = new byte[weights.Length / 2];
        byte[] odd = new byte[even.Length];
        for (int i = 0; i < even.Length; i++) {
            even[i] = weights[2 * i];
            odd[i] = weights[2 * i + 1];
        }
        File.WriteAllBytes(destination + ".even", even);
        File.WriteAllBytes(destination + ".odd", odd);
    }
}
'@
}
foreach($component in @('encoder','decoder','joiner')){
 Copy-Item -LiteralPath "$stage\$modelName\${component}_jit_trace-pnnx.ncnn.param" -Destination "$assets\$component.param"
 [NestHubVoicePacking]::Split("$stage\$modelName\${component}_jit_trace-pnnx.ncnn.bin","$assets\$component.bin")
}
Copy-Item -LiteralPath "$stage\$modelName\tokens.txt" -Destination $assets
Copy-Item -LiteralPath "$PSScriptRoot\voice-licenses" -Destination "$assets\licenses" -Recurse
