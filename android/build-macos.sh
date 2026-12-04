#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

android=$(cd -- "$(dirname -- "$0")" && pwd -P)
project=$(dirname -- "$android")
release="$project/release"
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
tools="$sdk/build-tools/35.0.0"
android_jar="$sdk/platforms/android-35/android.jar"
cache=${NEST_ANDROID_VOICE_CACHE:-$HOME/Library/Caches/NestHub/voice-dependencies}
keystore=${NEST_ANDROID_KEYSTORE:-$HOME/.config/nesthub/signing/nesthub.p12}
password_file=${NEST_ANDROID_PASSWORD_FILE:-$HOME/.config/nesthub/signing/password.txt}
baseline=${NEST_ANDROID_BASELINE_APK:-}
expected_signer=${NEST_ANDROID_SIGNER_SHA256:-}

if [[ -z ${JAVA_HOME:-} && -x /usr/libexec/java_home ]]; then
  JAVA_HOME=$(/usr/libexec/java_home -v 17)
fi
[[ -n ${JAVA_HOME:-} ]] || fail '请用 JAVA_HOME 指定 JDK 17。'
java="$JAVA_HOME/bin/java"
for executable in "$java" "$JAVA_HOME/bin/javac" "$JAVA_HOME/bin/jar" \
  "$JAVA_HOME/bin/keytool" "$tools/aapt2" "$tools/zipalign"; do
  [[ -x "$executable" ]] || fail "找不到构建工具 $executable"
done
for dependency in node curl tar; do
  command -v "$dependency" >/dev/null || fail "找不到 $dependency"
done
for required in "$android_jar" "$tools/lib/d8.jar" "$tools/lib/apksigner.jar"; do
  [[ -r "$required" ]] || fail "找不到 SDK 文件 $required"
done
[[ -f "$keystore" && -r "$keystore" && -s "$password_file" ]] ||
  fail '需要原发布签名的 PKCS#12 密钥库和独立密码文件。'
[[ -n "$baseline" || -n "$expected_signer" ]] ||
  fail '请提供 NEST_ANDROID_BASELINE_APK 或 NEST_ANDROID_SIGNER_SHA256。'

apk_signer() {
  local info
  info=$("$java" -jar "$tools/lib/apksigner.jar" verify --print-certs "$1") || return 1
  printf '%s\n' "$info" | awk '
    /^Signer #[0-9]+ certificate SHA-256 digest:/ { signer=$NF; ++count }
    END { if (count != 1) exit 1; print signer }
  '
}

expected_signer=$(printf '%s' "$expected_signer" | tr '[:upper:]' '[:lower:]' | tr -d ':')
if [[ -n "$baseline" ]]; then
  baseline_signer=$(apk_signer "$baseline") || fail '无法验证基准 APK 的单一签名。'
  [[ -z "$expected_signer" || "$expected_signer" == "$baseline_signer" ]] ||
    fail '基准 APK 与提供的证书指纹不一致。'
  expected_signer=$baseline_signer
fi
[[ "$expected_signer" =~ ^[0-9a-f]{64}$ ]] || fail '证书指纹必须是 SHA-256。'

sha256() {
  node --input-type=module - "$1" <<'NODE'
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';

const hash = createHash('sha256');
for await (const chunk of createReadStream(process.argv[2])) hash.update(chunk);
console.log(hash.digest('hex'));
NODE
}

mkdir -p -- "$release" "$cache"
out=$(mktemp -d "$release/.nesthub-build.XXXXXX")
cache_stage=''
cleanup() {
  [[ "$out" != "$release"/.nesthub-build.?????? ]] || rm -rf -- "$out"
  [[ "$cache_stage" != "$cache"/.nesthub-download.?????? ]] || rm -rf -- "$cache_stage"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

"$JAVA_HOME/bin/keytool" -exportcert -alias nesthub -storetype PKCS12 \
  -keystore "$keystore" -storepass:file "$password_file" -file "$out/signer.der" >/dev/null
[[ $(sha256 "$out/signer.der") == "$expected_signer" ]] ||
  fail '密钥库证书与原发布签名不一致。'

version_fields=$(node --input-type=module - "$android/AndroidManifest.xml" <<'NODE'
import {readFileSync} from 'node:fs';

const manifest = readFileSync(process.argv[2], 'utf8').match(/<manifest\b[^>]*>/)?.[0] ?? '';
const packageId = manifest.match(/\bpackage=["']([^"']+)["']/)?.[1];
const version = manifest.match(/\bandroid:versionName=["']([^"']+)["']/)?.[1];
const versionCode = Number(manifest.match(/\bandroid:versionCode=["'](\d+)["']/)?.[1]);
if (packageId !== 'cn.nesthub.home' || !/^\d+\.\d+\.\d+$/.test(version) ||
    !Number.isSafeInteger(versionCode) || versionCode <= 0) {
  throw Error('Android 安装包身份或版本无效。');
}
console.log(version, versionCode);
NODE
)
read -r version version_code <<< "$version_fields"

voice_archive() {
  local name=$1 tag=$2 asset_id=$3 digest=$4 source
  local path="$cache/$name" pending="$cache_stage/$name"
  if [[ -f "$path" && $(sha256 "$path") == "$digest" ]]; then
    printf '%s\n' "$path"
    return
  fi
  for source in "https://github.com/k2-fsa/sherpa-ncnn/releases/download/$tag/$name" \
    "https://api.github.com/repos/k2-fsa/sherpa-ncnn/releases/assets/$asset_id"; do
    if curl --fail --silent --show-error --location --connect-timeout 15 --max-time 100 \
      --header 'Accept: application/octet-stream' --output "$pending" "$source" &&
      [[ $(sha256 "$pending") == "$digest" ]]; then
      mv -f -- "$pending" "$path"
      printf '%s\n' "$path"
      return
    fi
  done
  fail "无法下载并校验 $name（SHA-256 $digest）。"
}

cache_stage=$(mktemp -d "$cache/.nesthub-download.XXXXXX")
# Keep the offline runtime and model pins in sync with prepare-offline-voice.ps1.
runtime=$(voice_archive 'sherpa-ncnn-v2.1.15-android.tar.bz2' 'v2.1.15' '293762348' \
  '7fbdb6f8bb1f8ec092467ed61d9ec85c01f060d125ccf632ef9d7ec5816d4a65')
model_name='sherpa-ncnn-streaming-zipformer-zh-14M-2023-02-23'
model=$(voice_archive "$model_name.tar.bz2" 'models' '154794736' \
  'b12f7af0ee53b9ec7089579349b8536d03ec0b4a0e1f4d8ea26be14c395e597f')
voice_stage="$out/offline-voice"
voice_assets="$out/assets/voice-model"
mkdir -p -- "$voice_stage" "$voice_assets" "$out/gen" "$out/classes" "$out/dex"
cp -R -- "$project/public/." "$out/assets"
tar -xf "$runtime" -C "$voice_stage"
tar -xf "$model" -C "$voice_stage"
for abi in arm64-v8a armeabi-v7a x86_64 x86; do
  mkdir -p -- "$out/lib/$abi"
  cp -- "$voice_stage/jniLibs/$abi/libncnn.so" "$voice_stage/jniLibs/$abi/libsherpa-ncnn-jni.so" "$out/lib/$abi/"
done

node --input-type=module - "$voice_stage/$model_name" "$voice_assets" <<'NODE'
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const [model, assets] = process.argv.slice(2);
for (const component of ['encoder', 'decoder', 'joiner']) {
  const prefix = join(model, `${component}_jit_trace-pnnx.ncnn`);
  copyFileSync(`${prefix}.param`, join(assets, `${component}.param`));
  const weights = readFileSync(`${prefix}.bin`);
  if (weights.length % 2 !== 0) throw Error(`${component} 语音模型权重字节数无效。`);
  const even = Buffer.alloc(weights.length / 2);
  const odd = Buffer.alloc(weights.length / 2);
  for (let index = 0; index < even.length; index += 1) {
    even[index] = weights[2 * index];
    odd[index] = weights[2 * index + 1];
  }
  writeFileSync(join(assets, `${component}.bin.even`), even);
  writeFileSync(join(assets, `${component}.bin.odd`), odd);
}
copyFileSync(join(model, 'tokens.txt'), join(assets, 'tokens.txt'));
NODE
cp -R -- "$android/voice-licenses" "$voice_assets/licenses"

"$tools/aapt2" compile --dir "$android/res" -o "$out/res.zip"
"$tools/aapt2" link -o "$out/base.apk" -I "$android_jar" \
  --manifest "$android/AndroidManifest.xml" --java "$out/gen" "$out/res.zip"
find "$android/src" "$out/gen" -type f -name '*.java' -print0 > "$out/sources"
sources=()
while IFS= read -r -d '' source; do
  sources+=("$source")
done < "$out/sources"
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 8 -target 8 -classpath "$android_jar" \
  -d "$out/classes" "${sources[@]}"
"$JAVA_HOME/bin/jar" cf "$out/classes.jar" -C "$out/classes" .
"$java" -cp "$tools/lib/d8.jar" com.android.tools.r8.D8 --min-api 26 --lib "$android_jar" \
  --output "$out/dex" "$out/classes.jar"
"$JAVA_HOME/bin/jar" uf "$out/base.apk" -C "$out/dex" classes.dex \
  -C "$out" assets -C "$out" lib
"$tools/zipalign" -P 16 -f 4 "$out/base.apk" "$out/aligned.apk"

apk="NestHub-$version.apk"
"$java" -jar "$tools/lib/apksigner.jar" sign --ks "$keystore" --ks-type PKCS12 \
  --ks-key-alias nesthub --ks-pass "file:$password_file" --v4-signing-enabled false \
  --out "$out/$apk" "$out/aligned.apk"
actual_signer=$(apk_signer "$out/$apk") || fail '签名 APK 验证失败。'
[[ "$actual_signer" == "$expected_signer" ]] || fail 'APK 签名与原发布签名不一致。'
"$tools/zipalign" -P 16 -c 4 "$out/$apk"

apk_hash=$(sha256 "$out/$apk")
node --input-type=module - "$out/$apk" "$out/android-update.json" "$version" "$version_code" "$apk_hash" <<'NODE'
import {stat, writeFile} from 'node:fs/promises';

const [apk, manifest, version, versionCode, sha256] = process.argv.slice(2);
const {size} = await stat(apk);
if (size <= 0 || size > 32 * 1024 * 1024) throw Error('APK 大小超出 32 MiB 应用内更新限制。');
await writeFile(manifest, JSON.stringify({version, versionCode: Number(versionCode), size, sha256}));
NODE
mv -f -- "$out/$apk" "$release/$apk"
mv -f -- "$out/android-update.json" "$release/android-update.json"
printf 'Android %s (%s)\nAPK: %s\nSHA-256: %s\n证书 SHA-256: %s\n' \
  "$version" "$version_code" "$release/$apk" "$apk_hash" "$actual_signer"
