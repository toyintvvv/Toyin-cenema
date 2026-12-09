require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { pipeline } = require('stream/promises');
const { tmdb, shape, app } = require('./server');
const webPort=Number(process.env.PORT||3000);
app.listen(webPort,()=>console.log(`[TOYIN] Mini App/API listening on ${webPort}`));
const token=process.env.BOT_TOKEN, ownerId=String(process.env.OWNER_ID||'');
if(!token) throw new Error('Set BOT_TOKEN in .env');
if(!process.env.TMDB_API_KEY) console.warn('[TOYIN] TMDB_API_KEY is empty; movie catalogue/search will fail until configured.');
const bot=new TelegramBot(token,{polling:true});
const dbPath=path.resolve(process.env.DATABASE_PATH||'./data/toyin-cenema.json');
fs.mkdirSync(path.dirname(dbPath),{recursive:true});
let db={users:[],force:[],quality:{},movieQuality:{},live:[],price:0};
try{db={...db,...JSON.parse(fs.readFileSync(dbPath,'utf8'))};}catch{}
const save=()=>fs.writeFileSync(dbPath,JSON.stringify(db,null,2));
const sessions=new Map(), cache=new Map(), streamCache=new Map(), PAGE=7;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function retryDelay(error,attempt){const h=error.response?.headers?.['retry-after'];if(h){const seconds=Number(h);if(Number.isFinite(seconds))return Math.max(500,Math.min(seconds*1000,30000));const date=Date.parse(h);if(Number.isFinite(date))return Math.max(500,Math.min(date-Date.now(),30000));}return Math.min(1000*(2**attempt)+Math.random()*500,10000);}
async function axiosGetRetry(url,options={},maxRetries=3){for(let attempt=0;;attempt++){try{return await axios.get(url,options);}catch(error){const status=error.response?.status;if(status!==429&&![500,502,503,504].includes(status))throw error;if(attempt>=maxRetries)throw error;await sleep(retryDelay(error,attempt));}}}
function providerError(error,where){const status=error.response?.status;const body=error.response?.data;const detail=typeof body==='string'?body:(body?.message||body?.error||body?.detail);if(status===429)return `${where} returned HTTP 429 (rate limit). The provider is temporarily throttling requests${detail?`: ${String(detail).slice(0,180)}`:''}. Wait a little and try again.`;if(error.code==='ENOTFOUND'||error.code==='EAI_AGAIN')return `${where} hostname could not be resolved (${error.hostname||'DNS lookup failed'}). This source has an invalid, expired, or temporarily unavailable domain.`;return `${where} failed${status?` (HTTP ${status})`:''}: ${detail||error.message||'Unknown error'}`;}
function requiredChannels(){
  const env=(process.env.FORCE_JOIN_CHANNELS||'').split(',').map(x=>x.trim()).filter(Boolean).map(x=>({chat:x, url:x.startsWith('@')?`https://t.me/${x.slice(1)}`:null, label:x}));
  const saved=(db.force||[]).map(x=>typeof x==='string'?{chat:x,url:x.startsWith('@')?`https://t.me/${x.slice(1)}`:null,label:x}:x);
  return [...new Map([...env,...saved].map(x=>[String(x.chat),x])).values()];
}
const esc=s=>String(s??'').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const isOwner=id=>String(id)===ownerId;
const keyboard=rows=>({inline_keyboard:rows});
const MINI_APP_URL=(process.env.MINI_APP_URL||process.env.APP_URL||'').replace(/\/$/,'');
function miniAppButton(text,id,type,season,episode,action){if(!MINI_APP_URL)return {text,url:type==='tv'?`https://vidlink.pro/tv/${id}/${season||1}/${episode||1}`:`https://vidlink.pro/movie/${id}`};const q=new URLSearchParams({id:String(id),type,action});if(season)q.set('season',String(season));if(episode)q.set('episode',String(episode));return {text,web_app:{url:`${MINI_APP_URL}/?${q.toString()}`}};}
function remember(u){if(!db.users.some(x=>String(x.id)===String(u.id)))db.users.push({id:u.id,first_name:u.first_name||'',username:u.username||''});save();}
async function joined(id){if(isOwner(id))return true;for(const ch of requiredChannels()){try{const m=await bot.getChatMember(ch.chat,id);if(!['creator','administrator','member'].includes(m.status))return false;}catch{return false;}}return true;}
async function joinPrompt(chatId){const channels=requiredChannels();const rows=channels.map(x=>[{text:`📢 JOIN ${String(x.label||x.chat).slice(0,45)}`,...(x.url?{url:x.url}:{callback_data:'noop'})}]);rows.push([{text:'✅ I HAVE JOINED',callback_data:'checkjoin'}]);return bot.sendMessage(chatId,'🔒 <b>CHANNEL SUBSCRIPTION REQUIRED</b>\nJoin every channel below, then tap I HAVE JOINED.',{parse_mode:'HTML',reply_markup:keyboard(rows)});}
async function ytsTorrents(title, year){
  const params=new URLSearchParams({query_term:title,limit:'10',sort_by:'seeds',order_by:'desc'});
  const {data}=await axios.get(`https://yts.mx/api/v2/list_movies.json?${params.toString()}`,{timeout:15000,headers:{'User-Agent':'TOYIN-CENEMA/1.0'}});
  const movies=data?.data?.movies||[];
  const normalized=String(title||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const match=movies.find(x=>String(x.title||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()===normalized && (!year || Number(x.year)===Number(String(year).slice(0,4))))
    || movies.find(x=>String(x.title||'').toLowerCase().includes(normalized) && (!year || Math.abs(Number(x.year)-Number(String(year).slice(0,4)))<=1))
    || movies[0];
  return (match?.torrents||[]).filter(t=>t.url||t.hash).slice(0,4).map(t=>({quality:t.quality||'Unknown',type:t.type||'torrent',size:t.size||'',url:t.download||(t.hash?`https://yts.mx/torrent/download/${t.hash}`:t.url)}));
}
const STREAM_API_BASE=(process.env.CURIOUS_STREAM_API_BASE||'https://curiousapis.name.ng/stream_movies').replace(/\/$/,'');
const CURIOUS_API_KEY=process.env.CURIOUS_API_KEY||'';
const CURIOUS_API_KEY_HEADER=(process.env.CURIOUS_API_KEY_HEADER||'x-api-key').trim();
const MAX_TELEGRAM_VIDEO_BYTES=Number(process.env.MAX_VIDEO_MB||49)*1024*1024;
async function getImdbId(type,tmdbId){
  const endpoint=type==='tv'?`/tv/${tmdbId}/external_ids`:`/movie/${tmdbId}/external_ids`;
  const data=await tmdb(endpoint);
  return data?.imdb_id||null;
}
async function getProviderStreams(type,imdbId,season,episode,forceRefresh=false){
  const key=[type,imdbId,season||'',episode||''].join(':');
  const cached=streamCache.get(key);
  if(!forceRefresh&&cached&&Date.now()-cached.time<300000)return cached.streams;
  const params=new URLSearchParams({id:imdbId});
  const route=type==='tv'?'/movies/stream/tv':'/movies/stream/movie';
  if(type==='tv'){params.set('season',String(season));params.set('episode',String(episode));}
  const apiHeaders={Accept:'application/json','User-Agent':'TOYIN-CENEMA/1.0'};
  if(CURIOUS_API_KEY){if(!CURIOUS_API_KEY_HEADER)throw new Error('CURIOUS_API_KEY_HEADER must name the API-key header.');apiHeaders[CURIOUS_API_KEY_HEADER]=CURIOUS_API_KEY;}
  let data;
  try{({data}=await axiosGetRetry(`${STREAM_API_BASE}${route}?${params.toString()}`,{timeout:30000,headers:apiHeaders},3));}
  catch(error){throw new Error(providerError(error,'Curious stream API'));}
  if(data?.status!=='success'||!Array.isArray(data.streams)||!data.streams.length)throw new Error(data?.message||'The streaming provider returned no video sources.');
  const streams=data.streams.filter(x=>x?.url&&/^https?:\/\//i.test(x.url));
  if(!streams.length)throw new Error('Curious API returned no usable direct video URLs.');
  streamCache.set(key,{streams,time:Date.now()});
  return streams;
}
function chooseStream(streams,preferred){
  const rank={'360p':360,'480p':480,'720p':720,'1080p':1080,'1440p':1440,'2160p':2160};
  const target=rank[preferred]||720;
  return [...streams].sort((a,b)=>{
    const qa=rank[a.quality]||0,qb=rank[b.quality]||0;
    return Math.abs(qa-target)-Math.abs(qb-target);
  })[0];
}
function streamHost(stream){try{return new URL(stream.url).host.toLowerCase();}catch{return '';}}
function retryAfterMs(error){
  const value=error.response?.headers?.['retry-after'];
  if(!value)return null;
  const seconds=Number(value);
  if(Number.isFinite(seconds))return Math.max(0,seconds*1000);
  const date=Date.parse(value);
  return Number.isFinite(date)?Math.max(0,date-Date.now()):null;
}
async function openVideoStream(stream){
  const headers={...(stream.headers||{})};
  if(stream.referer_required)headers.Referer=stream.referer_required;
  if(!headers['User-Agent']&&!headers['user-agent'])headers['User-Agent']='Mozilla/5.0 TOYIN-CENEMA/1.0';
  return axios.get(stream.url,{responseType:'stream',timeout:120000,maxRedirects:5,headers});
}
async function deliverVideo(chatId,type,tmdbId,season,episode,uid,title,requestedQuality){
  const imdbId=await getImdbId(type,tmdbId);
  if(!imdbId)throw new Error('TMDB did not return an IMDb ID for this title. Check that the selected title is correct.');
  let streams=await getProviderStreams(type,imdbId,season,episode);
  const preferred=requestedQuality||db.movieQuality[tmdbId]||db.quality[uid]||process.env.DEFAULT_QUALITY||'720p';
  const rank={'360p':360,'480p':480,'720p':720,'1080p':1080,'1440p':1440,'2160p':2160};
  const target=rank[String(preferred).toLowerCase()]||720;
  const ordered=[...streams].sort((a,b)=>{
    const exactA=String(a.quality||'').toLowerCase()===String(preferred).toLowerCase()?0:1;
    const exactB=String(b.quality||'').toLowerCase()===String(preferred).toLowerCase()?0:1;
    return exactA-exactB || Math.abs((rank[String(a.quality||'').toLowerCase()]||0)-target)-Math.abs((rank[String(b.quality||'').toLowerCase()]||0)-target);
  });
  const attempted=new Set(), blockedHosts=new Set(), dnsFailedHosts=new Set();
  let response=null, selected=null, lastError=null, saw429=false, sawDnsFailure=false;
  // Try the chosen quality first, then other qualities/sources. Never hammer a host
  // after it has returned 429; move to a different CDN host if one is available.
  for(let refresh=0;refresh<2&&!response;refresh++){
    for(const candidate of ordered){
      const host=streamHost(candidate);
      if(attempted.has(candidate.url)||(host&&dnsFailedHosts.has(host))||(saw429&&host&&blockedHosts.has(host)))continue;
      attempted.add(candidate.url);
      try{response=await openVideoStream(candidate);selected=candidate;break;}
      catch(error){
        lastError=error;
        if(error.code==='ENOTFOUND'||error.code==='EAI_AGAIN'){
          sawDnsFailure=true;if(host)dnsFailedHosts.add(host);
        }else if(error.response?.status===429){
          saw429=true;if(host)blockedHosts.add(host);
          const wait=retryAfterMs(error);
          if(wait!==null&&wait>0&&wait<=30000)await sleep(wait);
          // A long Retry-After is not ignored: don't retry this host early.
        }else if(error.response?.status!==404&&error.response?.status!==410&&error.response?.status!==403){
          // Keep trying other advertised streams for transient/network errors.
        }
      }
    }
    if(!response&&refresh===0){
      try{
        const fresh=await getProviderStreams(type,imdbId,season,episode,true);
        const known=new Set(ordered.map(x=>x.url));
        for(const item of fresh)if(!known.has(item.url))ordered.push(item);
      }catch(error){lastError=error;}
    }
  }
  if(!response){
    if(saw429&&!sawDnsFailure)throw new Error('Every available video source was rate-limited (HTTP 429). The bot tried other advertised qualities/sources and refreshed the stream list, but no unthrottled CDN was available. Wait for the provider Retry-After period or contact the stream provider.');
    if(sawDnsFailure)throw new Error('One or more advertised video sources had hostnames that DNS could not resolve (for example, an ENOTFOUND domain). The bot skipped those broken hosts and tried the other advertised links, then refreshed the stream list. No reachable video source remained. The stream provider must replace or repair the invalid source URLs.');
    throw new Error(lastError?providerError(lastError,'Video source/CDN'):'No available video source could be opened.');
  }
  const declared=Number(response.headers['content-length']||0);
  if(declared&&declared>MAX_TELEGRAM_VIDEO_BYTES){response.data.destroy();throw new Error(`The ${selected.quality||'selected'} video is too large for this bot upload limit (${process.env.MAX_VIDEO_MB||49} MB).`);}
  const tempPath=path.join(os.tmpdir(),`toyin-${Date.now()}-${Math.random().toString(16).slice(2)}.mp4`);
  try{
    let bytes=0;
    response.data.on('data',chunk=>{bytes+=chunk.length;if(bytes>MAX_TELEGRAM_VIDEO_BYTES)response.data.destroy(new Error('Video exceeds the configured bot upload limit.'));});
    await pipeline(response.data,fs.createWriteStream(tempPath));
    const stat=fs.statSync(tempPath);
    if(!stat.size)throw new Error('The provider returned an empty video file.');
    const caption=`🎬 ${title}\n🎚 Quality: ${selected.quality||'Provider default'}\n📺 Source: ${selected.source||streamHost(selected)||'Curious API'}`;
    await bot.sendVideo(chatId,fs.createReadStream(tempPath),{caption,supports_streaming:true},{filename:`${String(title||'video').replace(/[^a-z0-9_-]/gi,'_')}.mp4`,contentType:'video/mp4'});
  }finally{try{fs.unlinkSync(tempPath);}catch{}}
}
async function showQualityOptions(chatId,type,tmdbId,season,episode,action){
  const isTv=type==='tv';
  const details=await tmdb(isTv?`/tv/${tmdbId}`:`/movie/${tmdbId}`);
  const title=isTv?`${details.name||'Series'} S${season}E${episode}`:(details.title||'Movie');
  const imdbId=await getImdbId(type,tmdbId);
  if(!imdbId)throw new Error('Could not find an IMDb ID for this selected title in TMDB.');
  const streams=await getProviderStreams(type,imdbId,season,episode);
  const available=[...new Set(streams.map(x=>String(x.quality||'').toLowerCase()).filter(Boolean))].sort((a,b)=>(Number(a.replace('p',''))||0)-(Number(b.replace('p',''))||0));
  if(!available.length)throw new Error('The stream API returned links without quality labels.');
  const rows=[];
  for(let i=0;i<available.length;i+=2)rows.push(available.slice(i,i+2).map(q=>({text:`🎚 ${q}`,callback_data:`pickq:${action}:${tmdbId}:${type}:${season||0}:${episode||0}:${q}`})));
  rows.push([{text:'⬅️ BACK',callback_data:'back'}]);
  return bot.sendMessage(chatId,`🎬 ${esc(title)}\n🆔 IMDb: ${esc(imdbId)}\n\nSelect video quality:`,{parse_mode:'HTML',reply_markup:keyboard(rows)});
}
async function trending(){const k='trend';if(cache.has(k)&&Date.now()-cache.get(k).time<300000)return cache.get(k).items;const d=await tmdb('/trending/all/week');const items=d.results.filter(x=>['movie','tv'].includes(x.media_type)).map(shape);cache.set(k,{items,time:Date.now()});return items;}
function listMarkup(items,page,uid){const start=page*PAGE,rows=items.slice(start,start+PAGE).map((m,i)=>[{text:`🎬 ${start+i+1}. ${m.title}`.slice(0,60),callback_data:`title:${m.media_type||'movie'}:${m.id}`}]);const nav=[];if(page)nav.push({text:'⬅️ PREVIOUS',callback_data:`page:${page-1}`});nav.push({text:`${page+1}/${Math.max(1,Math.ceil(items.length/PAGE))}`,callback_data:'noop'});if(start+PAGE<items.length)nav.push({text:'NEXT ➡️',callback_data:`page:${page+1}`});rows.push(nav,[{text:'🔎 SEARCH',callback_data:'search'},{text:'👤 ACCOUNT',callback_data:'account'}],[{text:'🎞 LIVE MOVIES',callback_data:'live'},{text:'⚙️ QUALITY',callback_data:'quality'}]);if(isOwner(uid))rows.push([{text:'🛠 ADMIN',callback_data:'admin'}]);return keyboard(rows);}
async function sendList(chatId,items,page=0,uid=chatId,editMsg){if(!items.length)return bot.sendMessage(chatId,'No titles found.');page=Math.max(0,Math.min(page,Math.ceil(items.length/PAGE)-1));sessions.set(chatId,{mode:'list',items,page});const m=items[page*PAGE];const caption=`🎬 <b>${esc(process.env.BOT_NAME||'TOYIN CENEMA')}</b>\n\n🔥 FEATURED: <b>${esc(m.title)}</b>\n\nChoose a title below. Page ${page+1}/${Math.ceil(items.length/PAGE)}.`;const opts={parse_mode:'HTML',reply_markup:listMarkup(items,page,uid)};if(editMsg){try{return await bot.editMessageText(caption,{chat_id:chatId,message_id:editMsg,...opts});}catch{}}
if(m.poster||process.env.START_IMAGE){try{return await bot.sendPhoto(chatId,m.poster||process.env.START_IMAGE,{caption, ...opts});}catch{}}return bot.sendMessage(chatId,caption,opts);}
async function showTitle(chatId,type,id,uid){const tv=type==='tv';const d=await tmdb(`/${tv?'tv':'movie'}/${id}`,{append_to_response:'videos,credits'});const m=shape({...d,media_type:type});const trailer=d.videos?.results?.find(x=>x.site==='YouTube'&&x.type==='Trailer');const rows=[];if(trailer)rows.push([{text:'▶️ WATCH TRAILER',url:`https://www.youtube.com/watch?v=${trailer.key}`}]);
rows.push([miniAppButton('🎬 WATCH',id,type,1,1,'watch')],[miniAppButton('⬇️ DOWNLOAD',id,type,1,1,'download')]);
if(tv&&d.seasons?.length)rows.push(...d.seasons.filter(s=>s.season_number>0).slice(0,12).map(s=>[{text:`📺 Season ${s.season_number} (${s.episode_count} eps)`,callback_data:`season:${id}:${s.season_number}`} ]));
if(isOwner(uid))rows.push([{text:'⚙️ SET QUALITY FOR THIS TITLE',callback_data:`settitlequality:${id}`}]);rows.push([{text:'⬅️ BACK TO MOVIES',callback_data:'back'}]);const cap=`🎬 <b>${esc(m.title)}</b>\n⭐ Rating: ${m.rating??'N/A'}\n📅 Release: ${esc(m.release_date||'N/A')}\n🎚 Quality: ${db.movieQuality[id]||db.quality[uid]||process.env.DEFAULT_QUALITY||'720p'}\n\n${esc(m.overview||'No synopsis available.')}`;const opts={caption:cap,parse_mode:'HTML',reply_markup:keyboard(rows)};if(m.poster){try{return await bot.sendPhoto(chatId,m.poster,opts);}catch{}}return bot.sendMessage(chatId,cap,{parse_mode:'HTML',reply_markup:keyboard(rows)});}
bot.onText(/^\/start(?:\s|$)/,async msg=>{remember(msg.from);if(!(await joined(msg.from.id)))return joinPrompt(msg.chat.id);try{await sendList(msg.chat.id,await trending(),0,msg.from.id);}catch(e){console.error(e);bot.sendMessage(msg.chat.id,`Catalogue unavailable: ${esc(e.message)}` ,{parse_mode:'HTML'});}});
bot.onText(/^\/admin$/,async msg=>{if(!isOwner(msg.from.id))return;bot.sendMessage(msg.chat.id,`🛠 ADMIN PANEL\nUsers: ${db.users.length}\nForce-join channels: ${requiredChannels().length}\nPrice: NGN ${db.price||0}/month`,{reply_markup:keyboard([[{text:'👤 USERS',callback_data:'adusers'}],[{text:'📣 BROADCAST',callback_data:'broadcast'}],[{text:'➕ ADD FORCE JOIN',callback_data:'force'}],[{text:'📋 LIST FORCE JOIN',callback_data:'forcelist'}],[{text:'➖ REMOVE FORCE JOIN',callback_data:'forceremove'}],[{text:'💰 PRICING',callback_data:'pricing'}],[{text:'🎞 LIVE MOVIES',callback_data:'adminlive'}],[{text:'🎚 SET MOVIE QUALITY',callback_data:'moviequality'}]])});});
bot.on('callback_query',async q=>{const chat=q.message.chat.id,uid=q.from.id,data=q.data||'';try{await bot.answerCallbackQuery(q.id);}catch{}try{
if(data==='noop')return;
if(data==='checkjoin'){if(await joined(uid))return sendList(chat,await trending(),0,uid);return bot.answerCallbackQuery(q.id,{text:'Join all required channels first.',show_alert:true});}
if(!isOwner(uid) && requiredChannels().length && !(await joined(uid)))return joinPrompt(chat);
if(data==='back'){const s=sessions.get(chat);return sendList(chat,s?.items||await trending(),s?.page||0,uid,q.message.message_id);}
if(data.startsWith('page:')){const s=sessions.get(chat);if(s)return sendList(chat,s.items,Number(data.split(':')[1]),uid,q.message.message_id);}
if(data==='search'){sessions.set(chat,{mode:'search'});return bot.sendMessage(chat,'🔎 Send the movie or TV series title.');}
if(data==='account')return bot.sendMessage(chat,`👤 ACCOUNT\nID: ${uid}\nPreferred quality: ${db.quality[uid]||process.env.DEFAULT_QUALITY||'720p'}\nPlan: Free`);
if(data==='quality')return bot.sendMessage(chat,'Choose preferred quality:',{reply_markup:keyboard([['360p','480p','720p','1080p'].map(x=>({text:x,callback_data:`quality:${x}`})),[{text:'⬅️ BACK',callback_data:'back'}]])});
if(data.startsWith('quality:')){db.quality[uid]=data.split(':')[1];save();return bot.sendMessage(chat,`Preferred quality set to ${db.quality[uid]}.`);}
if(data==='moviequality'){if(!isOwner(uid))return; sessions.set(chat,{mode:'moviequality'}); return bot.sendMessage(chat,'Send the TMDB movie/TV ID and quality separated by |\nExample: 12345|1080p\nAllowed: 360p, 480p, 720p, 1080p.');}
if(data.startsWith('settitlequality:')){if(!isOwner(uid))return;const id=data.split(':')[1];sessions.set(chat,{mode:'titlequality',id});return bot.sendMessage(chat,`Send quality for TMDB title ${id}: 360p, 480p, 720p, or 1080p.`);}
if(data==='live')return bot.sendMessage(chat,db.live.length?`🎞 LIVE MOVIES\n${db.live.map(esc).join('\n')}`:'No live movie announcements.');
if(data.startsWith('title:')){if(!(await joined(uid)))return joinPrompt(chat);const [,type,id]=data.split(':');return showTitle(chat,type,id,uid);}
if(data.startsWith('season:')){const [,id,se]=data.split(':');const d=await tmdb(`/tv/${id}/season/${se}`);const eps=d.episodes||[];const rows=[];for(let i=0;i<eps.length;i+=2){rows.push(eps.slice(i,i+2).map(e=>({text:`▶️ EP ${String(e.episode_number).padStart(2,'0')}`,callback_data:`episode:${id}:${se}:${e.episode_number}`})));}rows.push([{text:'⬅️ BACK',callback_data:'back'}]);return bot.sendMessage(chat,`📺 SEASON ${se}\nChoose an episode:`,{reply_markup:keyboard(rows)});}
if(data.startsWith('episode:')){const [,id,se,ep]=data.split(':');const d=await tmdb(`/tv/${id}/season/${se}/episode/${ep}`);const rows=[[miniAppButton('🎬 WATCH',id,'tv',se,ep,'watch')],[miniAppButton('⬇️ DOWNLOAD',id,'tv',se,ep,'download')],[{text:'⬅️ BACK TO EPISODES',callback_data:`season:${id}:${se}`}]];const caption=`📺 <b>${esc(d.name||`Episode ${ep}`)}</b>\nSeason ${se} • Episode ${ep}\nQuality: ${db.movieQuality[id]||db.quality[uid]||process.env.DEFAULT_QUALITY||'720p'}`;if(d.still_path){try{return await bot.sendPhoto(chat,`https://image.tmdb.org/t/p/w500${d.still_path}`,{caption,parse_mode:'HTML',reply_markup:keyboard(rows)});}catch{}}return bot.sendMessage(chat,caption,{parse_mode:'HTML',reply_markup:keyboard(rows)});}
if(data.startsWith('watch:')){const parts=data.split(':');const id=parts[1],type=parts[2];const url=type==='tv'?`https://vidlink.pro/tv/${id}/${Number(parts[3])||1}/${Number(parts[4])||1}`:`https://vidlink.pro/movie/${id}`;return bot.sendMessage(chat,'Opening the player:',{reply_markup:keyboard([[{text:'▶️ OPEN VIDLINK PLAYER',url}]])});}
if(data.startsWith('download:')){const parts=data.split(':');const id=parts[1],type=parts[2];const isTv=type==='tv',season=isTv?Number(parts[3]):null,episode=isTv?Number(parts[4]):null;try{return await showQualityOptions(chat,type,id,season,episode,'download');}catch(err){console.error('[stream lookup]',err.message);return bot.sendMessage(chat,`❌ Could not load available qualities: ${esc(err.message)}`,{parse_mode:'HTML'});}}
if(data.startsWith('pickq:')){const parts=data.split(':');const [,action,id,type,se0,ep0,quality]=parts;const isTv=type==='tv',season=isTv?Number(se0):null,episode=isTv?Number(ep0):null;try{const details=await tmdb(isTv?`/tv/${id}`:`/movie/${id}`);const title=isTv?`${details.name||'Series'} S${season}E${episode}`:(details.title||'Movie');const imdbId=await getImdbId(type,id);if(!imdbId)throw new Error('TMDB did not return an IMDb ID for this title.');const streams=await getProviderStreams(type,imdbId,season,episode);const chosen=chooseStream(streams,quality);if(!chosen)throw new Error(`No ${quality} download source is available.`);const size=chosen.size?`\n📦 Size: ${esc(chosen.size)}`:'';return bot.sendMessage(chat,`⬇️ <b>DOWNLOAD LINK READY</b>\n🎬 ${esc(title)}\n🎚 Quality: ${esc(chosen.quality||quality)}${size}\n\nTap below to open the video download.`,{parse_mode:'HTML',reply_markup:keyboard([[{text:`⬇️ DOWNLOAD ${String(chosen.quality||quality).toUpperCase()}`,url:chosen.url}]])});}catch(err){console.error('[download link]',err.message);return bot.sendMessage(chat,`❌ Could not create download link: ${esc(err.message)}`,{parse_mode:'HTML'});}}
if(data==='forcelist'){if(!isOwner(uid))return;const list=requiredChannels().map((x,i)=>`${i+1}. ${x.label||x.chat}`).join('\n');return bot.sendMessage(chat,list||'No force-join channels configured.');}
if(['admin','adusers','broadcast','force','forceremove','pricing','adminlive'].includes(data)){if(!isOwner(uid))return;if(data==='admin')return bot.sendMessage(chat,'Use /admin for admin controls.');if(data==='adusers')return bot.sendMessage(chat,db.users.slice(0,100).map(x=>`${x.id} — ${x.first_name}`).join('\n')||'No users');sessions.set(chat,{mode:data});return bot.sendMessage(chat,({broadcast:'Send the message to broadcast.',force:'Send a public channel @username, or a private channel as: -100CHANNEL_ID|https://t.me/+INVITE_LINK. The bot must be an administrator in that channel.',forceremove:'Send the channel @username or its numeric chat ID to remove.',pricing:'Send the monthly price as a number.',adminlive:'Send a live movie announcement.'})[data]);}
}catch(e){console.error('[callback]',e);bot.sendMessage(chat,`Request failed: ${esc(e.message)}`,{parse_mode:'HTML'});}});
bot.on('message',async msg=>{if(!msg.text||msg.text.startsWith('/'))return;remember(msg.from);if(!isOwner(msg.from.id)&&requiredChannels().length&&!(await joined(msg.from.id)))return joinPrompt(msg.chat.id);const s=sessions.get(msg.chat.id);if(!s)return;const text=msg.text.trim();try{
if(s.mode==='search'){sessions.delete(msg.chat.id);const d=await tmdb('/search/multi',{query:text,include_adult:false});const items=d.results.filter(x=>['movie','tv'].includes(x.media_type)).map(shape);return sendList(msg.chat.id,items,0,msg.from.id);}
if(!isOwner(msg.from.id))return;
if(s.mode==='moviequality'||s.mode==='titlequality'){const parts=(s.mode==='titlequality'?`${s.id}|${text}`:text).split('|').map(x=>x.trim());const id=parts[0],quality=parts[1];if(!/^\d+$/.test(id)||!['360p','480p','720p','1080p'].includes(quality))return bot.sendMessage(msg.chat.id,'Use TMDB_ID|360p (or 480p, 720p, 1080p).');db.movieQuality[id]=quality;save();sessions.delete(msg.chat.id);return bot.sendMessage(msg.chat.id,`Quality for title ${id} set to ${quality}.`);}
if(s.mode==='force'){const parts=text.split('|').map(x=>x.trim());const chat=parts[0];const url=parts[1]||(chat.startsWith('@')?`https://t.me/${chat.slice(1)}`:null);if(!/^@[A-Za-z0-9_]{5,}$/.test(chat)&&! /^-100\d+$/.test(chat))return bot.sendMessage(msg.chat.id,'Invalid channel. Use @publicchannel or -100CHANNEL_ID|https://t.me/+INVITE_LINK.');if(url&&!/^https:\/\/t\.me\//.test(url))return bot.sendMessage(msg.chat.id,'Invite link must start with https://t.me/');if(!db.force.some(x=>(typeof x==='string'?x:x.chat)===chat))db.force.push({chat,url,label:chat});save();sessions.delete(msg.chat.id);return bot.sendMessage(msg.chat.id,`Force-join channel ${chat} saved. Make sure the bot is an administrator there.`);}
if(s.mode==='forceremove'){const before=db.force.length;db.force=db.force.filter(x=>(typeof x==='string'?x:x.chat)!==text);save();sessions.delete(msg.chat.id);return bot.sendMessage(msg.chat.id,before===db.force.length?'No matching saved channel was found.':'Force-join channel removed.');}
if(s.mode==='pricing'){if(!/^\d+$/.test(text))return bot.sendMessage(msg.chat.id,'Send a whole number.');db.price=Number(text);save();sessions.delete(msg.chat.id);return bot.sendMessage(msg.chat.id,'Price updated.');}
if(s.mode==='adminlive'){db.live.push(text);save();return bot.sendMessage(msg.chat.id,'Live movie announcement added. Send /done when finished.');}
if(s.mode==='broadcast'){let ok=0,fail=0;for(const u of db.users){try{await bot.copyMessage(u.id,msg.chat.id,msg.message_id);ok++;}catch{fail++;}}sessions.delete(msg.chat.id);return bot.sendMessage(msg.chat.id,`Broadcast complete. Delivered: ${ok}; failed: ${fail}.`);}
}catch(e){console.error('[message]',e);bot.sendMessage(msg.chat.id,'That request failed. Check the server logs.');}});
bot.onText(/^\/done$/,msg=>{if(isOwner(msg.from.id)){sessions.delete(msg.chat.id);bot.sendMessage(msg.chat.id,'Finished.');}});
bot.onText(/^\/clearforce$/,msg=>{if(isOwner(msg.from.id)){db.force=[];save();bot.sendMessage(msg.chat.id,'Force-join list cleared.');}});
bot.on('polling_error',e=>console.error('[Telegram polling]',e.message));
console.log(`[TOYIN CENEMA] Telegram bot running on Node.js polling. Owner=${ownerId||'not set'}`);
process.on('SIGINT', () => bot.stopPolling().finally(() => process.exit(0)));
process.on('SIGTERM', () => bot.stopPolling().finally(() => process.exit(0)));
