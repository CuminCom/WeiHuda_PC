use ring::{digest::{digest, SHA256}, signature::{Ed25519KeyPair, KeyPair}};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, env, fs, path::{Path, PathBuf}, process};
use zeroize::Zeroize;
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN}};
#[path = "../plugin_directory.rs"]
mod plugin_directory;
use plugin_directory::{DirectoryPayload, SignedDirectory};

const TRUSTED: [u8; 32] = [0xbe,0x38,0x9f,0x53,0x80,0x23,0x42,0x8d,0xf9,0x78,0xb8,0x82,0x6e,0xe8,0x8f,0x0b,0xb4,0x67,0xf4,0xc5,0x9a,0x7a,0x76,0x2f,0x75,0x37,0x6b,0xb2,0xb9,0x26,0xc7,0x43];
#[derive(Serialize)] struct Manifest { format:u32, id:String, name:String, version:String, abi:u32, module_sha256:String, permissions:BTreeSet<CatalogCapability> }
#[derive(Serialize)] struct Payload<'a> { domain:&'static str, manifest:&'a Manifest }
#[derive(Serialize)] struct Signed { manifest:Manifest, signature:String }

#[derive(Clone, Copy)]
enum PluginKind {
    Evaluation,
    Enrollment,
}

impl PluginKind {
    fn manifest(self, module: &[u8]) -> Manifest {
        let (id, name, version, permissions) = match self {
            Self::Evaluation => (
                "hnu-course-evaluation",
                "期终教学评价",
                "1.0.3",
                vec![CatalogCapability::Ui, CatalogCapability::EvaluationRead, CatalogCapability::EvaluationStage, CatalogCapability::EvaluationSubmit],
            ),
            Self::Enrollment => (
                "hnu-course-enrollment",
                "选课助手",
                "0.2.0",
                vec![CatalogCapability::Ui, CatalogCapability::StorageLocal, CatalogCapability::EnrollmentRead, CatalogCapability::EnrollmentSubmit],
            ),
        };
        Manifest {
            format: 1,
            id: id.into(),
            name: name.into(),
            version: version.into(),
            abi: 1,
            module_sha256: digest(&SHA256, module).as_ref().iter()
                .map(|byte| format!("{byte:02x}")).collect(),
            permissions: permissions.into_iter().collect(),
        }
    }
}

#[derive(Debug)] enum KeyError { Format, Parse, Mismatch }
fn fail(message: &str) -> ! { eprintln!("插件签名失败：{message}。没有生成插件包。"); process::exit(2) }
fn dpapi_blob(input: &[u8]) -> Result<Vec<u8>, ()> {
    const MAX_BLOB: usize = 1_048_576;
    if input.is_empty() || input.len() > MAX_BLOB { return Err(()); }

    // A raw DPAPI blob is binary. Otherwise accept only UTF-8 with an optional
    // BOM and ASCII whitespace around an even-length hexadecimal representation.
    if input[0] != 0xef || input.get(1..3) != Some(&[0xbb, 0xbf]) {
        // Do not interpret ordinary binary data as text merely because some bytes
        // happen to be ASCII hex characters.
        if input.iter().any(|b| !b.is_ascii_hexdigit() && !b.is_ascii_whitespace()) {
            return Ok(input.to_vec());
        }
    }

    let text = if input.starts_with(&[0xef, 0xbb, 0xbf]) { &input[3..] } else { input };
    if !text.is_ascii() { return Err(()); }
    let digits: Vec<u8> = text.iter().copied().filter(|b| !b.is_ascii_whitespace()).collect();
    if digits.is_empty() || digits.len() % 2 != 0 || digits.len() / 2 > MAX_BLOB
        || !digits.iter().all(u8::is_ascii_hexdigit) {
        return Err(());
    }
    let mut decoded = Vec::with_capacity(digits.len() / 2);
    for pair in digits.chunks_exact(2) {
        let hi = (pair[0] as char).to_digit(16).ok_or(())? as u8;
        let lo = (pair[1] as char).to_digit(16).ok_or(())? as u8;
        decoded.push((hi << 4) | lo);
    }
    Ok(decoded)
}
fn unprotect(b:&[u8])->Result<Vec<u8>,()> {
    let mut blob = dpapi_blob(b)?;
    let i=CRYPT_INTEGER_BLOB{cbData:blob.len() as u32,pbData:blob.as_mut_ptr()}; let mut o=CRYPT_INTEGER_BLOB{cbData:0,pbData:std::ptr::null_mut()};
    let ok = unsafe{CryptUnprotectData(&i,std::ptr::null_mut(),std::ptr::null(),std::ptr::null(),std::ptr::null(),CRYPTPROTECT_UI_FORBIDDEN,&mut o)};
    blob.zeroize();
    if ok==0||o.pbData.is_null(){return Err(())}
    let source=unsafe{std::slice::from_raw_parts_mut(o.pbData,o.cbData as usize)}; let v=source.to_vec(); source.zeroize(); unsafe{LocalFree(o.pbData.cast());} Ok(v)
}
fn b64(s:&str)->Option<Vec<u8>> {
    let mut o=Vec::new(); let(mut a,mut n,mut pad,mut ended)=(0u32,0u8,0usize,false);
    let valid=(|| {
        for c in s.bytes().filter(|c|!c.is_ascii_whitespace()) {
            if c==b'=' { pad+=1; ended=true; if pad>2{return false} continue }
            if ended{return false}
            let v=match c { b'A'..=b'Z'=>c-b'A', b'a'..=b'z'=>c-b'a'+26, b'0'..=b'9'=>c-b'0'+52, b'+'=>62, b'/'=>63, b'-'=>62, b'_'=>63, _=>return false } as u32;
            a=(a<<6)|v; n+=6; if n>=8 { n-=8; o.push((a>>n) as u8) }
        }
        !(n==6 || (pad>0 && s.bytes().filter(|c|!c.is_ascii_whitespace()).count()%4!=0) || (n>0 && (a&((1<<n)-1))!=0))
    })();
    if valid { Some(o) } else { o.zeroize(); None }
}fn add_text(s:&str, out:&mut Vec<Vec<u8>>) {
    let t=s.trim();
    if let Some(encoded)=t.strip_prefix("base64:") { if let Some(v)=b64(encoded){out.push(v)} return }
    if t.starts_with("-----BEGIN PRIVATE KEY-----")&&t.ends_with("-----END PRIVATE KEY-----") { if let Some(v)=b64(t.trim_start_matches("-----BEGIN PRIVATE KEY-----").trim_end_matches("-----END PRIVATE KEY-----")){out.push(v)} return }
    if let Some(v)=b64(t) { if !v.is_empty(){out.push(v)} }
}
fn collect(v: &serde_json::Value, depth: usize, out:&mut Vec<Vec<u8>>) {
    if depth>4{return}
    match v {
        serde_json::Value::String(s)=>add_text(s,out),
        serde_json::Value::Object(m)=> for name in ["privateKey","secretKey","key"] { if let Some(child)=m.get(name){collect(child,depth+1,out)} },
        _=>{}
    }
}
fn candidates(clear:&[u8])->Result<Vec<Vec<u8>>,KeyError> {
    let mut out=Vec::new();
    if clear.len()==32 || (clear.len()>0 && clear[0]==0x30) { out.push(clear.to_vec()); }
    if clear.len() % 2 == 0
        && clear.chunks_exact(2).all(|pair| pair[1] == 0 && pair[0].is_ascii_graphic()) {
        // Accept only strict printable ASCII UTF-16LE so binary key material is
        // never reinterpreted as text. Zero the temporary decoded text afterward.
        let mut ascii = Vec::with_capacity(clear.len() / 2);
        ascii.extend(clear.chunks_exact(2).map(|pair| pair[0]));
        if let Ok(text) = std::str::from_utf8(&ascii) {
            let t = text.trim();
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(t) {
                collect(&json, 0, &mut out);
            } else {
                add_text(t, &mut out);
            }
        }
        ascii.zeroize();
    } else if let Ok(text) = std::str::from_utf8(clear) {
        let t = text.trim();
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(t) {
            collect(&json, 0, &mut out);
        } else {
            add_text(t, &mut out);
        }
    }
    let mut supported=Vec::new();
    for mut v in out.drain(..) { if v.len()==32 || (v.len()>0 && v[0]==0x30) { supported.push(v) } else { v.zeroize() } }
    if supported.is_empty(){Err(KeyError::Format)}else{Ok(supported)}
}
fn ed25519_pkcs8_seed(der: &[u8]) -> Option<Vec<u8>> {
    // Strictly accept the single 48-byte Ed25519 PrivateKeyInfo form used by
    // this application: no optional fields, alternate encodings, or trailing data.
    const PREFIX: [u8; 16] = [
        0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
        0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
    ];
    if der.len() != 48 || der.get(..PREFIX.len())? != PREFIX {
        return None;
    }
    Some(der[16..48].to_vec())
}
fn trusted_pair(clear:&mut Vec<u8>)->Result<Ed25519KeyPair,KeyError> {
    let mut options=match candidates(clear) { Ok(v)=>v, Err(e)=>{clear.zeroize();return Err(e)} };
    let mut parsed=false;
    let mut mismatch=false;
    let mut matched=None;
    for mut bytes in options.drain(..) {
        let mut seed = ed25519_pkcs8_seed(&bytes);
        let parsed_key=if bytes.len()==32 {
            Ed25519KeyPair::from_seed_unchecked(&bytes)
        } else if let Some(seed_bytes) = seed.as_ref() {
            Ed25519KeyPair::from_seed_unchecked(seed_bytes)
        } else {
            Ed25519KeyPair::from_pkcs8(&bytes)
        };
        match parsed_key {
            Ok(pair)=>{parsed=true;if pair.public_key().as_ref()==TRUSTED {matched=Some(pair)}else{mismatch=true}},
            Err(_)=>{}
        }
        if let Some(seed_bytes) = seed.as_mut() { seed_bytes.zeroize(); }
        bytes.zeroize();
    }
    clear.zeroize();
    matched.ok_or(if parsed&&mismatch {KeyError::Mismatch} else {KeyError::Parse})
}
fn encode(b:&[u8])->String { const T:&[u8]=b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"; let mut s=String::new(); for c in b.chunks(3){let x=((c[0]as u32)<<16)|(((*c.get(1).unwrap_or(&0))as u32)<<8)|(*c.get(2).unwrap_or(&0))as u32;for j in 0..(c.len()+1){s.push(T[((x>>(18-6*j))&63)as usize]as char)}}s }

#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
enum CatalogCapability { Ui, EvaluationRead, EvaluationStage, EvaluationSubmit, EnrollmentRead, EnrollmentSubmit, StorageLocal }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ManifestTemplate {
    id: String,
    name: String,
    version: String,
    abi: u32,
    permissions: BTreeSet<CatalogCapability>,
}

impl ManifestTemplate {
    fn read(path: &Path, module: &[u8]) -> Result<Manifest, &'static str> {
        let bytes = fs::read(path).map_err(|_| "无法读取清单模板")?;
        if bytes.len() > 64 * 1024 { return Err("清单模板过大"); }
        let template: Self = serde_json::from_slice(&bytes).map_err(|_| "清单模板格式无效")?;
        if template.id.is_empty() || template.id.len() > 64 || !template.id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
            || template.name.trim().is_empty() || template.name.len() > 160 || template.abi != 1
            || template.version.parse::<semver::Version>().is_err() || template.permissions.is_empty()
            || ((template.permissions.contains(&CatalogCapability::EvaluationStage) || template.permissions.contains(&CatalogCapability::EvaluationSubmit)) && !template.permissions.contains(&CatalogCapability::EvaluationRead))
            || (template.permissions.contains(&CatalogCapability::EnrollmentSubmit) && !template.permissions.contains(&CatalogCapability::EnrollmentRead))
        { return Err("清单模板字段无效"); }
        Ok(Manifest {
            format: 1, id: template.id, name: template.name, version: template.version,
            abi: template.abi, permissions: template.permissions,
            module_sha256: digest(&SHA256,module).as_ref().iter().map(|byte| format!("{byte:02x}")).collect(),
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CatalogManifest {
    format: u32,
    id: String,
    name: String,
    version: String,
    abi: u32,
    module_sha256: String,
    permissions: BTreeSet<CatalogCapability>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CatalogEntry {
    manifest: CatalogManifest,
    publisher: String,
    summary: String,
    category: String,
    package_sha256: String,
    package_url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UnsignedCatalog {
    format: u32,
    issued_at: i64,
    expires_at: i64,
    entries: Vec<CatalogEntry>,
}

#[derive(Serialize)]
struct CatalogSignaturePayload<'a> {
    domain: &'static str,
    format: u32,
    issued_at: i64,
    expires_at: i64,
    entries: &'a [CatalogEntry],
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SignedCatalog {
    format: u32,
    issued_at: i64,
    expires_at: i64,
    entries: Vec<CatalogEntry>,
    signature: String,
}

fn is_lower_hex_64(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn validate_catalog(catalog: &UnsignedCatalog) -> Result<(), &'static str> {
    if catalog.format != 1 || catalog.issued_at < 0 || catalog.expires_at <= catalog.issued_at {
        return Err("目录格式或有效期无效");
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?.as_secs() as i64;
    if catalog.issued_at > now || catalog.expires_at <= now || catalog.entries.len() > 256 {
        return Err("目录时间范围或条目数无效");
    }
    let mut ids = BTreeSet::new();
    for entry in &catalog.entries {
        let m = &entry.manifest;
        if m.format != 1 || m.abi != 1 || m.id.is_empty() || m.id.len() > 64
            || !m.id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
            || m.name.trim().is_empty() || m.name.len() > 160
            || semver::Version::parse(&m.version).is_err()
            || !is_lower_hex_64(&m.module_sha256) || m.permissions.is_empty()
            || ((m.permissions.contains(&CatalogCapability::EvaluationStage)
                || m.permissions.contains(&CatalogCapability::EvaluationSubmit))
                && !m.permissions.contains(&CatalogCapability::EvaluationRead))
            || (m.permissions.contains(&CatalogCapability::EnrollmentSubmit)
                && !m.permissions.contains(&CatalogCapability::EnrollmentRead))
            || ((m.permissions.contains(&CatalogCapability::EnrollmentRead)
                || m.permissions.contains(&CatalogCapability::EnrollmentSubmit))
                && m.id != "hnu-course-enrollment")
            || !ids.insert(m.id.as_str()) {
            return Err("插件清单或 ID 无效");
        }
        if entry.publisher.trim().is_empty() || entry.publisher.len() > 120
            || entry.summary.trim().is_empty() || entry.summary.len() > 500
            || entry.category.trim().is_empty() || entry.category.len() > 80
            || !is_lower_hex_64(&entry.package_sha256) {
            return Err("目录条目元数据无效");
        }
        let url = url::Url::parse(&entry.package_url).map_err(|_| "插件包 URL 无效")?;
        let mut parts = url.path().split('/');
        let allowed = url.scheme() == "https" && url.host_str() == Some("github.com")
            && url.username().is_empty() && url.password().is_none() && url.port().is_none()
            && url.query().is_none() && url.fragment().is_none()
            && matches!((parts.next(), parts.next(), parts.next(), parts.next(), parts.next(), parts.next(), parts.next()),
                (Some(""), Some("CuminCom"), Some("WeiHuda_PC_Plugins"), Some("releases"), Some("download"), Some(tag), Some(asset))
                if !tag.is_empty() && !asset.is_empty() && !asset.contains('/'));
        if !allowed { return Err("插件包来源不受信任"); }
    }
    Ok(())
}

fn sign_catalog(input: &Path, output: &Path, pair: &Ed25519KeyPair) -> Result<(), &'static str> {
    if input == output { return Err("输入与输出不能是同一路径"); }
    let input_canonical = fs::canonicalize(input).map_err(|_| "无法读取输入目录")?;
    if output.exists() {
        let output_canonical = fs::canonicalize(output).map_err(|_| "输出路径已存在")?;
        if input_canonical == output_canonical { return Err("禁止原地覆盖输入目录"); }
        return Err("拒绝覆盖已存在的输出文件");
    }
    let metadata = fs::metadata(&input_canonical).map_err(|_| "无法读取输入目录")?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > 1_048_576 {
        return Err("输入目录文件大小无效");
    }
    let bytes = fs::read(&input_canonical).map_err(|_| "无法读取输入目录")?;
    if let Ok(directory) = serde_json::from_slice::<DirectoryPayload>(&bytes) {
        directory.validate(epoch()?).map_err(|_| "统一目录条目或有效期无效")?;
        let payload = directory.signature_bytes().map_err(|_| "目录签名内容序列化失败")?;
        let signed = SignedDirectory { payload: directory, signature: encode(pair.sign(&payload).as_ref()) };
        return write_catalog(output, &signed);
    }
    let catalog: UnsignedCatalog = serde_json::from_slice(&bytes).map_err(|_| "目录 JSON 格式无效或包含额外字段")?;
    validate_catalog(&catalog)?;
    let payload = serde_json::to_vec(&CatalogSignaturePayload {
        domain: "weihuda-plugin-catalog-v1",
        format: catalog.format,
        issued_at: catalog.issued_at,
        expires_at: catalog.expires_at,
        entries: &catalog.entries,
    }).map_err(|_| "目录签名内容序列化失败")?;
    let signed = SignedCatalog {
        format: catalog.format,
        issued_at: catalog.issued_at,
        expires_at: catalog.expires_at,
        entries: catalog.entries,
        signature: encode(pair.sign(&payload).as_ref()),
    };
    write_catalog(output, &signed)
}

fn write_catalog(output: &Path, signed: &impl Serialize) -> Result<(), &'static str> {
    let output_bytes = serde_json::to_vec(signed).map_err(|_| "签名目录序列化失败")?;
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(output)
        .map_err(|_| "无法创建输出文件（文件可能已存在）")?;
    use std::io::Write;
    file.write_all(&output_bytes).map_err(|_| "写入签名目录失败")?;
    file.sync_all().map_err(|_| "保存签名目录失败")?;
    Ok(())
}

fn epoch() -> Result<i64, &'static str> {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64).map_err(|_| "系统时间无效")
}

fn verify_signature(encoded: &str, payload: &[u8]) -> Result<(), &'static str> {
    let signature = b64(encoded).ok_or("目录签名编码无效")?;
    if signature.len() != 64 || encode(&signature) != encoded { return Err("目录签名编码或长度无效"); }
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, &TRUSTED)
        .verify(payload, &signature).map_err(|_| "目录签名与客户端固定信任公钥不匹配")
}

fn verify_catalog_file(path: &Path) -> Result<(), &'static str> {
    let metadata = fs::metadata(path).map_err(|_| "无法读取签名目录")?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > 1_048_576 {
        return Err("签名目录文件大小无效");
    }
    let bytes = fs::read(path).map_err(|_| "无法读取签名目录")?;
    if let Ok(signed) = serde_json::from_slice::<SignedDirectory>(&bytes) {
        signed.payload.validate(epoch()?).map_err(|_| "统一目录条目或有效期无效")?;
        let payload = signed.payload.signature_bytes().map_err(|_| "目录签名内容序列化失败")?;
        return verify_signature(&signed.signature, &payload);
    }
    let signed: SignedCatalog = serde_json::from_slice(&bytes).map_err(|_| "签名目录 JSON 无效")?;
    let unsigned = UnsignedCatalog {
        format: signed.format, issued_at: signed.issued_at, expires_at: signed.expires_at,
        entries: signed.entries.clone(),
    };
    validate_catalog(&unsigned)?;
    let payload = serde_json::to_vec(&CatalogSignaturePayload {
        domain: "weihuda-plugin-catalog-v1", format: signed.format,
        issued_at: signed.issued_at, expires_at: signed.expires_at, entries: &signed.entries,
    }).map_err(|_| "目录签名内容序列化失败")?;
    verify_signature(&signed.signature, &payload)
}

fn main(){
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.first().is_some_and(|arg| arg == "--verify-catalog") {
        if args.len() != 2 { eprintln!("用法: plugin-sign --verify-catalog <signed-catalog.json>"); process::exit(2); }
        match verify_catalog_file(Path::new(&args[1])) {
            Ok(()) => println!("目录签名、有效期和固定公钥均验证通过。"),
            Err(message) => fail(message),
        }
        return;
    }
    if args.first().is_some_and(|arg| arg == "--catalog") {
        if args.len() != 3 { eprintln!("用法: plugin-sign --catalog <unsigned-catalog.json> <signed-catalog.json>"); process::exit(2); }
        let dir = match env::var_os("LOCALAPPDATA") { Some(v) => v, None => fail("无法读取本机密钥") };
        let keyfile = PathBuf::from(dir).join("WeiHuda-PC-PluginSigning/plugin-signing-private.dpapi");
        let mut encrypted = fs::read(keyfile).unwrap_or_else(|_| fail("无法读取本机密钥"));
        let mut clear = match unprotect(&encrypted) { Ok(v) => { encrypted.zeroize(); v }, Err(_) => { encrypted.zeroize(); fail("DPAPI 解密失败") } };
        let pair = match trusted_pair(&mut clear) { Ok(p) => p, Err(KeyError::Format) => fail("密钥编码或格式不受支持"), Err(KeyError::Parse) => fail("Ed25519 密钥解析失败"), Err(KeyError::Mismatch) => fail("派生公钥与客户端固定信任公钥不匹配") };
        if let Err(message) = sign_catalog(Path::new(&args[1]), Path::new(&args[2]), &pair) { eprintln!("插件目录签名失败：{message}。没有输出密钥材料。"); process::exit(2); }
        println!("插件目录已签名并写入指定输出文件。");
        return;
    }
    let (kind, template, a) = if args.first().is_some_and(|arg| arg == "--manifest") && args.len() >= 3 {
        (PluginKind::Evaluation, Some(Path::new(&args[1])), &args[2..])
    } else if args.first().is_some_and(|arg| arg == "--enrollment") {
        (PluginKind::Enrollment, None, &args[1..])
    } else {
        (PluginKind::Evaluation, None, &args[..])
    };
    if !(1..=2).contains(&a.len()) || a[0].to_string_lossy().starts_with('-') {
        eprintln!("用法: plugin-sign [--enrollment | --manifest <template.json>] <module.wasm> [output.whpkg]");
        process::exit(2);
    }
    let module=fs::read(&a[0]).unwrap_or_else(|_|fail("输入文件无效")); if module.len()<8||!module.starts_with(b"\0asm\x01\0\0\0"){fail("输入文件无效")}
    let dir=match env::var_os("LOCALAPPDATA"){Some(v)=>v,None=>fail("无法读取本机密钥")}; let keyfile=PathBuf::from(dir).join("WeiHuda-PC-PluginSigning/plugin-signing-private.dpapi"); let encrypted=fs::read(keyfile).unwrap_or_else(|_|fail("无法读取本机密钥"));
    let mut encrypted=encrypted; let mut clear=match unprotect(&encrypted){Ok(v)=>{encrypted.zeroize();v},Err(_)=>{encrypted.zeroize();fail("DPAPI 解密失败")}};
    let pair=match trusted_pair(&mut clear){Ok(p)=>p,Err(KeyError::Format)=>fail("密钥编码或格式不受支持"),Err(KeyError::Parse)=>fail("Ed25519 密钥解析失败"),Err(KeyError::Mismatch)=>fail("派生公钥与客户端固定信任公钥不匹配")};
    eprintln!("密钥验证通过；编码类型已识别，派生公钥与固定信任公钥匹配。私钥材料未输出。");
    let m = match template {
        Some(path) => ManifestTemplate::read(path, &module).unwrap_or_else(|message| fail(message)),
        None => kind.manifest(&module),
    };
    let p=serde_json::to_vec(&Payload{domain:"weihuda-plugin-manifest-v1",manifest:&m}).unwrap_or_else(|_|fail("清单序列化失败")); let sig=encode(pair.sign(&p).as_ref()); let j=serde_json::to_vec(&Signed{manifest:m,signature:sig}).unwrap_or_else(|_|fail("签名清单序列化失败"));
    if a.len()==1 {println!("检查通过；未写入插件包。正式模式唯一输出：调用时指定的 .whpkg 文件。构建脚本另会生成 Cargo target 下的 Wasm。")} else {let out=PathBuf::from(&a[1]);if out.exists(){eprintln!("拒绝覆盖已有文件。");process::exit(2)}let mut pkg=b"WHPKG1\0\0".to_vec();pkg.extend_from_slice(&(j.len()as u32).to_be_bytes());pkg.extend(j);pkg.extend(module);if fs::write(&out,pkg).is_err(){fail("写入插件包失败")}println!("已生成插件包：{}",out.display())}
}
