require('dotenv').config();
const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');
const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
const miniStreams = new Map();
const STREAM_BASE = (process.env.CURIOUS_STREAM_API_BASE || 'https://curiousapis.name.ng/stream_movies').replace(/\/$/, '');
const streamKey = process.env.CURIOUS_API_KEY || '';
const streamKeyHeader = (process.env.CURIOUS_API_KEY_HEADER || 'x-api-key').trim();
function chooseMiniStream(streams, quality) { const rank={'360p':360,'480p':480,'720p':720,'1080p':1080,'1440p':1440,'2160p':2160}; const target=rank[quality]||720; return [...streams].sort((a,b)=>Math.abs((rank[a.quality]||0)-target)-Math.abs((rank[b.quality]||0)-target)); }

const TMDB = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const KEY = process.env.TMDB_API_KEY;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const tmdb = async (path, params = {}) => {
  if (!KEY) throw new Error('TMDB_API_KEY is not configured in Render environment variables.');
  for (let attempt = 0; ; attempt++) {
    try {
      const { data } = await axios.get(`${TMDB}${path}`, { params: { api_key: KEY, ...params }, timeout: 15000 });
      return data;
    } catch (error) {
      const status = error.response?.status;
      const retryable = !status || status === 429 || [500, 502, 503, 504].includes(status);
      if (!retryable || attempt >= 3) throw error;
      const retryAfter = Number(error.response?.headers?.['retry-after']);
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 15000)
        : Math.min(1000 * (2 ** attempt) + Math.random() * 400, 15000);
      await sleep(delay);
    }
  }
};
const shape = m => ({
  id: m.id, title: m.title || m.name || 'Untitled', overview: m.overview || '',
  poster: m.poster_path ? IMG + 'w500' + m.poster_path : null,
  backdrop: m.backdrop_path ? IMG + 'original' + m.backdrop_path : null,
  rating: m.vote_average ?? null, votes: m.vote_count ?? 0,
  release_date: m.release_date || m.first_air_date || null,
  language: m.original_language || null, media_type: m.media_type || 'movie', popularity: m.popularity ?? 0
});
function fail(res, e) {
  const status = e.response?.status || 500;
  res.status(status).json({ status: 'error', error: e.response?.data?.status_message || e.message || 'Request failed' });
}

app.get('/api/mini/streams', async (req,res) => {
  try { const type=req.query.type==='tv'?'tv':'movie', id=String(req.query.id||''); if(!/^\d+$/.test(id)) return res.status(400).json({error:'Invalid TMDB ID'}); const season=Number(req.query.season||0), episode=Number(req.query.episode||0); if(type==='tv'&&(!Number.isInteger(season)||season<1||!Number.isInteger(episode)||episode<1)) return res.status(400).json({error:'Season and episode are required'});
    const details=await tmdb(type==='tv'?'/tv/'+id:'/movie/'+id); const ext=await tmdb(type==='tv'?'/tv/'+id+'/external_ids':'/movie/'+id+'/external_ids'); const imdb=ext.imdb_id; if(!imdb) return res.status(404).json({error:'IMDb ID not available for this title'});
    const params=new URLSearchParams({id:imdb}); const route=type==='tv'?'/movies/stream/tv':'/movies/stream/movie'; if(type==='tv'){params.set('season',String(season));params.set('episode',String(episode));} const headers={Accept:'application/json','User-Agent':'TOYIN-CENEMA/1.0'}; if(streamKey){if(!streamKeyHeader)return res.status(500).json({error:'Curious API key header is not configured'});headers[streamKeyHeader]=streamKey;}
    const {data}=await axios.get(STREAM_BASE+route+'?'+params.toString(),{headers,timeout:30000}); if(data?.status!=='success'||!Array.isArray(data.streams))return res.status(404).json({error:data?.message||'No streams returned by provider'}); const streams=data.streams.filter(x=>x?.url&&/^https?:\/\//i.test(x.url)); const result=streams.map(x=>{const token=crypto.randomBytes(18).toString('hex');miniStreams.set(token,{url:x.url,headers:{...(x.headers||{}),...(x.referer_required?{Referer:x.referer_required}:{})},quality:x.quality||'Auto',expires:Date.now()+30*60*1000});return {token,quality:x.quality||'Auto'};}); const title=type==='tv'?(details.name||'TV episode'):(details.title||'Movie');res.json({status:'success',title,streams:result});
  } catch(e) { const status=e.response?.status||500; res.status(status).json({error:e.response?.data?.message||e.response?.data?.error||e.message||'Stream lookup failed'}); }
});
async function miniProxy(req,res,download){ const item=miniStreams.get(String(req.params.token||'')); if(!item||item.expires<Date.now()){miniStreams.delete(String(req.params.token||''));return res.status(404).send('Stream link expired. Reopen the title in Telegram.');} try { const headers={...item.headers,'User-Agent':'Mozilla/5.0 TOYIN-CENEMA/1.0'}; if(req.headers.range)headers.Range=req.headers.range; const upstream=await axios.get(item.url,{responseType:'stream',headers,timeout:60000,validateStatus:s=>s>=200&&s<400}); res.status(upstream.status); for(const h of ['content-type','content-length','content-range','accept-ranges'])if(upstream.headers[h])res.setHeader(h,upstream.headers[h]); if(download)res.setHeader('Content-Disposition','attachment; filename="toyin-cenema-video.mp4"'); else res.setHeader('Content-Disposition','inline'); upstream.data.on('error',()=>res.destroy()); upstream.data.pipe(res); } catch(e){res.status(e.response?.status||502).send('Video source unavailable: '+(e.message||'upstream error'));} }
app.get('/api/mini/play/:token',(req,res)=>miniProxy(req,res,false));
app.get('/api/mini/download/:token',(req,res)=>miniProxy(req,res,true));

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'TOYIN CENEMA' }));
app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.get('/api', (_req, res) => res.json({ api: 'TOYIN CENEMA API', version: '4.0.0', endpoints: ['/api/latest','/api/all','/api/trending?window=week','/api/search?q=title','/api/movie/:id','/api/tv/:id','/api/mini/streams'] }));
app.get('/api/latest', async (req,res) => { try { const d=await tmdb('/movie/now_playing',{page:req.query.page||1,region:req.query.region||'NG'}); res.json({status:'success',page:d.page,total_pages:d.total_pages,results:d.results.map(shape)}); } catch(e){fail(res,e);} });
app.get('/api/all', async (req,res) => { try { const d=await tmdb('/discover/movie',{page:req.query.page||1,sort_by:'popularity.desc'}); res.json({status:'success',page:d.page,total_pages:d.total_pages,results:d.results.map(shape)}); } catch(e){fail(res,e);} });
app.get('/api/trending', async (req,res) => { try { const w=req.query.window==='day'?'day':'week'; const d=await tmdb(`/trending/all/${w}`,{page:req.query.page||1}); res.json({status:'success',window:w,page:d.page,total_pages:d.total_pages,results:d.results.map(shape)}); } catch(e){fail(res,e);} });
app.get('/api/search', async (req,res) => { try { const q=String(req.query.q||'').trim(); if(!q)return res.status(400).json({error:'missing ?q='}); const d=await tmdb('/search/multi',{query:q,page:req.query.page||1,include_adult:false}); res.json({status:'success',query:q,page:d.page,total_results:d.total_results,results:d.results.filter(x=>['movie','tv'].includes(x.media_type)).map(shape)}); } catch(e){fail(res,e);} });
app.get('/api/movie/:id', async (req,res) => { try { const d=await tmdb(`/movie/${encodeURIComponent(req.params.id)}`,{append_to_response:'videos,credits,external_ids,similar'}); res.json({status:'success',...shape(d),runtime:d.runtime,genres:d.genres,imdb_id:d.external_ids?.imdb_id||null,cast:(d.credits?.cast||[]).slice(0,10).map(c=>({name:c.name,character:c.character,photo:c.profile_path?IMG+'w185'+c.profile_path:null})),trailer:d.videos?.results?.find(v=>v.site==='YouTube'&&v.type==='Trailer')?.key||null,similar:(d.similar?.results||[]).slice(0,10).map(shape)}); } catch(e){fail(res,e);} });
app.get('/api/tv/:id', async (req,res) => { try { const d=await tmdb(`/tv/${encodeURIComponent(req.params.id)}`,{append_to_response:'videos,credits,external_ids'}); res.json({status:'success',...shape(d),seasons:d.seasons,number_of_seasons:d.number_of_seasons,genres:d.genres,cast:(d.credits?.cast||[]).slice(0,10).map(c=>({name:c.name,character:c.character})),trailer:d.videos?.results?.find(v=>v.site==='YouTube'&&v.type==='Trailer')?.key||null}); } catch(e){fail(res,e);} });
app.get('/api/watch/:id', async (req,res) => { const t=process.env.LICENSED_WATCH_URL_TEMPLATE; if(!t)return res.json({status:'unavailable',id:req.params.id,message:'No licensed streaming provider is configured.'}); res.json({status:'success',id:req.params.id,provider:'configured licensed provider',url:t.replaceAll('{tmdb_id}',encodeURIComponent(req.params.id)),type:'provider'}); });
const port=Number(process.env.PORT||3000);
if(require.main===module) app.listen(port,()=>console.log(`TOYIN CENEMA API listening on ${port}`));
module.exports={app,tmdb,shape};
