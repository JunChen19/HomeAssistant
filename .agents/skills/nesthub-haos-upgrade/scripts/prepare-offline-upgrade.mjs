import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createReadStream,cpSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const app='nesthub_monitor';
const slug='local_'+app;
const imageName='local/amd64-addon-'+app;
const appArchive=slug+'.tar.gz';
const versionPattern=/^\d+\.\d+\.\d+$/;
const [workspace,baseArchive,backup,version,stagingParent]=process.argv.slice(2);
if(!workspace||!baseArchive||!backup||!versionPattern.test(version||'')||!stagingParent){
  console.error('Usage: node prepare-offline-upgrade.mjs WORKSPACE NODE_BASE_TAR FRESH_BACKUP_TAR VERSION PRIVATE_STAGING_DIR');
  process.exit(2);
}
const tar=(...args)=>execFileSync('tar.exe',args,{maxBuffer:16*1024*1024});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const readMember=(archive,entry)=>tar('-xOf',archive,entry);
const entries=(...args)=>tar(...args).toString('utf8').trim().split(/\r?\n/).filter(Boolean);
const cleanPath=name=>name.replace(/^\.\//,'');
const readJson=(archive,entry)=>JSON.parse(readMember(archive,entry));

function archiveFiles(archive){
  assert.ok(entries('-tvf',archive).every(line=>line.startsWith('-')||line.startsWith('d')),
    'Expected regular files and directories in '+archive);
  return entries('-tf',archive).filter(name=>name!=='./');
}

function newerVersion(target,current){
  assert.match(current,versionPattern);
  const targetParts=target.split('.').map(BigInt), currentParts=current.split('.').map(BigInt);
  const difference=targetParts.findIndex((part,index)=>part!==currentParts[index]);
  return difference!==-1&&targetParts[difference]>currentParts[difference];
}

async function hashStream(stream){
  const hash=createHash('sha256');
  for await(const bytes of stream)hash.update(bytes);
  return hash.digest('hex');
}

async function hashMember(archive,member){
  const reader=spawn('tar.exe',['-xOf',archive,member],{stdio:['ignore','pipe','inherit'],windowsHide:true});
  const finished=once(reader,'close');
  const hash=await hashStream(reader.stdout);
  const [code]=await finished;
  assert.equal(code,0,'Unable to read archive member '+member);
  return hash;
}

function listFiles(directory,base=''){
  return readdirSync(join(directory,base),{withFileTypes:true}).flatMap(entry=>{
    const relative=base+entry.name;
    if(entry.isDirectory())return listFiles(directory,relative+'/');
    assert.ok(entry.isFile(),'Unexpected file type in '+relative);
    return [relative];
  });
}

const workspaceRoot=resolve(workspace), base=resolve(baseArchive), baseline=resolve(backup);
const sourceConfig=readFileSync(join(workspaceRoot,'config.yaml'),'utf8');
assert.match(sourceConfig,/^slug:\s*nesthub_monitor\s*$/m,'Unexpected workspace app slug');
assert.match(sourceConfig,/^version:\s*["']?\d+\.\d+\.\d+["']?\s*$/m,'Missing app version');
const releaseCopy='COPY release/android-update.json release/NestHub-*.apk ./release/';
const recipe=readFileSync(join(workspaceRoot,'Dockerfile'),'utf8').split(/\r?\n/)
  .map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'));
const servesAndroidUpdates=recipe.includes(releaseCopy);
const supportedDockerfile=[
  'FROM node:24-bookworm-slim',
  'WORKDIR /app',
  'COPY server.mjs discovery.mjs controls.mjs ./',
  'COPY public/ ./public/',
  ...(servesAndroidUpdates?[releaseCopy]:[]),
  'ENV DATA_DIR=/data/nesthub HUB_HOST=0.0.0.0 NEST_HA_APP=1',
  'EXPOSE 8787',
  'CMD ["node", "server.mjs"]',
].join('\n');
assert.ok(recipe.join('\n')===supportedDockerfile,'Dockerfile changed. Reconcile the offline image recipe before packaging.');
const outer=archiveFiles(baseline);
const outerByName=new Map(outer.map(entry=>[cleanPath(entry),entry]));
assert.equal(outer.length,2,'Expected a backup containing only NestHub');
assert.ok(outerByName.has('backup.json')&&outerByName.has(appArchive),'Missing backup metadata or app archive');
const info=readJson(baseline,outerByName.get('backup.json'));
assert.equal(info.version,2);
assert.equal(info.type,'partial');
assert.ok(!info.protected&&!info.homeassistant&&!info.folders?.length,'Expected an unencrypted app-only backup');
assert.equal(info.addons?.length,1);
assert.equal(info.addons[0].slug,slug);
const previousVersion=info.addons[0].version;
assert.ok(newerVersion(version,previousVersion),'Target version must be newer than the backed up version');

const stage=mkdtempSync(join(resolve(stagingParent),'nesthub-'+version+'-'));
console.log('Staging: '+stage);
const rootfs=join(stage,'rootfs'), imageDir=join(stage,'image');
const kept=join(stage,'preserved'), qa=join(stage,'verify-db'), releaseDir=join(stage,'restore-package');
for(const directory of [join(rootfs,'app'),imageDir,kept,qa,releaseDir])mkdirSync(directory,{recursive:true});
writeFileSync(join(stage,'config.yaml'),sourceConfig.replace(/^version:[^\r\n]+/m,'version: "'+version+'"'));

const [manifest]=readJson(base,'manifest.json');
assert.ok(manifest.RepoTags.includes('node:24-bookworm-slim'),'Unexpected Node base image');
const imageConfig=/^(?:sha256:([a-f0-9]{64})|([a-f0-9]{64})\.json)$/.exec(manifest.Config);
assert.ok(imageConfig,'Unexpected image config path');
assert.ok(manifest.Layers.length&&manifest.Layers.every(layer=>/^[a-f0-9]{64}\.tar\.gz$/.test(layer)),'Unexpected base layer paths');
const configText=readMember(base,manifest.Config);
assert.equal(digest(configText),imageConfig[1]||imageConfig[2]);
const config=JSON.parse(configText);
assert.equal(config.os,'linux');
assert.equal(config.architecture,'amd64');
tar('-xf',base,'-C',imageDir,...manifest.Layers);
for(const layer of manifest.Layers)
  assert.equal(await hashStream(createReadStream(join(imageDir,layer))),layer.split('.')[0]);

for(const path of ['server.mjs','discovery.mjs','controls.mjs','public'])
  cpSync(join(workspaceRoot,path),join(rootfs,'app',path),{recursive:true});
if(servesAndroidUpdates){
  const sourceRelease=join(workspaceRoot,'release');
  const manifestPath=join(sourceRelease,'android-update.json');
  const update=JSON.parse(readFileSync(manifestPath,'utf8'));
  assert.match(update.version,versionPattern,'Invalid Android release version');
  assert.ok(Number.isSafeInteger(update.versionCode)&&update.versionCode>0,'Invalid Android version code');
  const apk='NestHub-'+update.version+'.apk';
  const selected=join(sourceRelease,apk);
  assert.equal(statSync(selected).size,update.size,'Android release size does not match its manifest');
  assert.equal(await hashStream(createReadStream(selected)),update.sha256,'Android release hash does not match its manifest');
  const targetRelease=join(rootfs,'app','release');
  mkdirSync(targetRelease);
  cpSync(manifestPath,join(targetRelease,'android-update.json'));
  for(const file of readdirSync(sourceRelease,{withFileTypes:true})){
    if(file.isFile()&&/^NestHub-.*\.apk$/.test(file.name))
      cpSync(join(sourceRelease,file.name),join(targetRelease,file.name));
  }
}
const appLayer='nesthub-'+version+'.tar';
tar('-cf',join(imageDir,appLayer),'--format','ustar','-C',rootfs,'app');
config.rootfs.diff_ids.push('sha256:'+await hashStream(createReadStream(join(imageDir,appLayer))));
(config.history??=[]).push({created:new Date().toISOString(),created_by:'Copy NestHub '+version+' application files'});
const container=config.config;
container.Env.push('DATA_DIR=/data/nesthub','HUB_HOST=0.0.0.0','NEST_HA_APP=1');
container.WorkingDir='/app';
container.Cmd=['node','server.mjs'];
container.ExposedPorts={'8787/tcp':{}};
container.Labels={...container.Labels,'io.hass.version':version,'io.hass.arch':'amd64','io.hass.type':'app',
  'io.hass.name':'栖家设备监控','io.hass.description':'家庭设备状态、设备控制与安卓告警'};
const newConfig=JSON.stringify(config), configId=digest(newConfig)+'.json';
const layers=[...manifest.Layers,appLayer];
const tag=imageName+':'+version;
writeFileSync(join(imageDir,configId),newConfig);
writeFileSync(join(imageDir,'manifest.json'),JSON.stringify([{Config:configId,RepoTags:[tag],Layers:layers}]));
const image=join(stage,'image.tar');
tar('-cf',image,'-C',imageDir,configId,...layers,'manifest.json');
assert.deepEqual(readJson(image,'manifest.json')[0].RepoTags,[tag]);
for(const path of listFiles(join(rootfs,'app'))){
  assert.equal(await hashMember(join(imageDir,appLayer),'app/'+path),
    await hashStream(createReadStream(join(rootfs,'app',path))));
}

tar('-xf',baseline,'-C',stage,outerByName.get(appArchive));
const inner=join(stage,appArchive), innerFiles=archiveFiles(inner);
assert.ok(innerFiles.every(name=>/^(?:\.\/)?(?:addon\.json|image\.tar|data(?:\/[A-Za-z0-9_.-]+)*\/?)$/.test(name)&&
  !cleanPath(name).split('/').some(part=>part==='.'||part==='..')),'Unexpected app archive path');
assert.equal(new Set(innerFiles.map(cleanPath)).size,innerFiles.length,'Duplicate app archive entries');
tar('-xf',inner,'-C',kept,...innerFiles.filter(name=>cleanPath(name)!=='image.tar'));
const addonPath=join(kept,'addon.json');
const addon=JSON.parse(readFileSync(addonPath,'utf8'));
assert.equal(addon.version,previousVersion);
assert.equal(addon.user.version,previousVersion);
assert.equal(addon.user.image,imageName);
assert.equal(addon.system.slug,app);

const dataRoot=join(kept,'data');
const dataFiles=new Map();
for(const path of listFiles(dataRoot)){
  const name='data/'+path;
  const member=innerFiles.find(entry=>cleanPath(entry)===name);
  const sha=await hashStream(createReadStream(join(kept,name)));
  assert.ok(member);
  assert.equal(await hashMember(inner,member),sha);
  dataFiles.set(name,sha);
}
const dbRoot=join(dataRoot,'nesthub');
assert.equal(statSync(join(dbRoot,'master.key')).size,32);
for(const file of readdirSync(dbRoot).filter(name=>name.startsWith('nesthub.sqlite')))
  cpSync(join(dbRoot,file),join(qa,file));
const db=new DatabaseSync(join(qa,'nesthub.sqlite'),{readOnly:true});
try{
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.ok(db.prepare('SELECT count(*) AS count FROM users').get().count>0,'No household account in backup');
}finally{db.close();}

const updatedAddon={...addon,version,state:'stopped',user:{...addon.user,version},system:{...addon.system,version}};
writeFileSync(addonPath,JSON.stringify(updatedAddon));
cpSync(image,join(kept,'image.tar'));
const innerRelease=join(releaseDir,appArchive);
tar('-czf',innerRelease,'-C',kept,'./addon.json','data','./image.tar');
for(const [path,sha] of dataFiles)assert.equal(await hashMember(innerRelease,path),sha);
assert.equal(await hashMember(innerRelease,'./image.tar'),await hashStream(createReadStream(image)));
const writtenAddon=readJson(innerRelease,'./addon.json');
assert.deepEqual(writtenAddon.user.options,addon.user.options);
assert.equal(writtenAddon.user.version,version);
const updatedInfo={...info,slug:randomBytes(4).toString('hex'),name:'NestHub '+version+' offline upgrade',
  date:new Date().toISOString(),protected:false,compressed:true,
  addons:[{...info.addons[0],version,size:statSync(innerRelease).size/1048576}]};
writeFileSync(join(releaseDir,'backup.json'),JSON.stringify(updatedInfo));
const output=join(stage,'nesthub-private-upgrade-'+version+'.tar');
tar('-cf',output,'-C',releaseDir,'.');
assert.deepEqual(archiveFiles(output).map(cleanPath).sort(),['backup.json',appArchive].sort());
console.log('Verified '+tag+' and '+dataFiles.size+' unchanged app data files.');
console.log('Restore archive: '+output);
