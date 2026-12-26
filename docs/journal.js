(() => {
'use strict';
const posts = window.JOURNAL;
const byId = new Map(posts.map(p=>[p.id,p]));
const bySlug = new Map(posts.filter(p=>p.legacySlug).map(p=>[p.legacySlug,p]));
// Artwork numbers stay fixed when a new article is prepended.
const chronology = new Map(posts.map((p,i)=>[p,i]));
const $ = (s,ctx=document)=>ctx.querySelector(s);
const $$ = (s,ctx=document)=>[...ctx.querySelectorAll(s)];
const app = $('#app'), root = document.documentElement;
const cats=['全部文章','AI 实践','安全研究','系统运维','功能测试','性能测试'];
const site='云飞的测试日志';
const pageSize=9;
const paths={
  moon:'<path d="M20.9 13.4A9 9 0 0 1 10.6 3.1 9 9 0 1 0 20.9 13.4Z"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
  search:'<circle cx="10.7" cy="10.7" r="7.8"/><path d="m16.5 16.5 5 5"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  grid:'<rect x="3" y="3" width="7" height="7" rx="1.25"/><rect x="14" y="3" width="7" height="7" rx="1.25"/><rect x="3" y="14" width="7" height="7" rx="1.25"/><rect x="14" y="14" width="7" height="7" rx="1.25"/>',
  list:'<path d="M8 5h13M8 12h13M8 19h13M3 5h.45M3 12h.45M3 19h.45"/>',
  bookmark:'<path d="M6.5 3h11A1.5 1.5 0 0 1 19 4.5V21l-7-4.5L5 21V4.5A1.5 1.5 0 0 1 6.5 3Z"/>',
  time:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="2.4"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  archive:'<path d="M4 9v11h16V9M9 13h6"/><rect x="2" y="4" width="20" height="5" rx="1.3"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h10"/>',
  back:'<path d="m14.5 6-6 6 6 6"/>',
  external:'<path d="M6 18 18 6M7 6h11v11"/>',
  star:'<path d="m12 2 3.08 6.4 7.02 1-5.08 4.97 1.2 7L12 18.06l-6.22 3.31 1.2-7L1.9 9.4l7.02-1z"/>',
  check:'<path d="m5 12 4 4L19 6"/>'
};
const icon=(name,size=20)=>`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
const escape=v=>String(v).replace(/[&"<>]/g,c=>({'&':'&amp;','"':'&quot;','<':'&lt;','>':'&gt;'}[c]));
const store={
 get(key){try{return localStorage.getItem('yf-'+key)}catch{return null}},
 set(key,value){try{localStorage.setItem('yf-'+key,value);return true}catch{return false}}
};
let saved = new Set();
try{saved = new Set(JSON.parse(store.get('saved')||'[]').filter(id=>byId.has(id)))}catch{}
let view = store.get('view')==='list'?'list':'grid';
let toastTimer;
function toast(message){
  $('#toast').textContent=message;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),1900);
}
const star=`<svg aria-hidden="true" class="twinkle" viewBox="0 0 38 38" shape-rendering="crispEdges">
 <path fill="#ef9724" d="M12 9h5v6h4v4h6v5h-6v4h-4v6h-5v-6H8v-4H2v-5h6v-4h4z"/><path fill="#ffdc53" d="M12 7h5v6h4v4h6v5h-6v4h-4v6h-5v-6H8v-4H2v-5h6v-4h4z"/>
 <path fill="#fff9b5" d="M13 13h3v5h4v3h-4v4h-3v-4H9v-3h4z"/><path fill="#fff" d="M28 0h4v5h5v4h-5v5h-4V9h-5V5h5zM30 26h3v3h3v3h-3v3h-3v-3h-3v-3h3z"/></svg>`;
const hero=`<section class="hero"><div class="wrap intro">
  <h1>${site}${star}</h1>
  <p>把调试时的疑问，<br>写成下次能用上的笔记。</p>
</div></section>`;
const postURL=p=>'#/post/'+p.id;
const category=cats.indexOf.bind(cats);
const badge=p=>`<span class="tag c${category(p.category)}">${p.category}</span>`;
function cover(p){
  const later=p.number>=9, n=p.number-(later?9:0), cols=later?4:3, rows=later?6:3;
  return `<div class="cover${later?' more':''}" aria-hidden="true"><i style="--x:${n%cols/(cols-1)*100}%;--y:${Math.floor(n/cols)/(rows-1)*100}%"></i></div>`;
}
const bookmark=p=>`<button class="icon-btn mark" data-save="${p.id}" aria-pressed="${saved.has(p.id)}" aria-label="${saved.has(p.id)?'取消收藏':'收藏文章'}" title="${saved.has(p.id)?'取消收藏':'收藏文章'}">${icon('bookmark',19)}</button>`;
const meta=p=>`<div class="meta">${badge(p)}<time datetime="${p.date}">${p.date}</time><span class="readtime">${icon('time',14)}${p.readingTime}</span></div>`;
const card=p=>`<article class="card">
  ${cover(p)}
  <div class="card-body">
    ${meta(p)}
    <h2><a href="${postURL(p)}">${escape(p.title).replace(/测试平台|安全测试(?!平台)|工程实践|防护实践|验证实践|排查记录|解决方案|视觉代理|安全|确定性/g,m=>'<span>'+m+'</span>')}</a></h2>
    <p>${escape(p.summary)}</p>
    ${bookmark(p)}
  </div>
</article>`;
const owner='xiaoxiaofeiduo';
const github='https://github.com/'+owner;
const ghLogo=`<svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="currentColor"><path d="M12 .6A11.66 11.66 0 0 0 8.31 23.3c.58.11.8-.25.8-.56v-2.18c-3.24.7-3.92-1.38-3.92-1.38-.53-1.34-1.3-1.7-1.3-1.7-1.05-.72.08-.71.08-.71 1.17.08 1.79 1.2 1.79 1.2 1.03 1.8 2.73 1.27 3.4.98.1-.75.4-1.27.74-1.56-2.59-.3-5.3-1.3-5.3-5.76 0-1.27.45-2.31 1.19-3.13-.12-.3-.51-1.48.12-3.1 0 0 .99-.31 3.21 1.19a11.15 11.15 0 0 1 5.85 0c2.22-1.5 3.2-1.2 3.2-1.2.64 1.63.25 2.81.13 3.11.75.82 1.2 1.86 1.2 3.13 0 4.48-2.73 5.45-5.32 5.75.42.36.79 1.06.79 2.16v3.2c0 .31.21.68.8.56A11.66 11.66 0 0 0 12 .6Z"/></svg>`;
const projects=[
 ['OrbiGate','用一个网关管理不同的模型和服务。','OrbiGate',9],
 ['Agent 测试平台','固定模型的工具调用，反复验证安全策略。','agent_test_platform',0],
 ['AI 对话模拟服务','在本地模拟聊天接口，控制每次返回的字数。','mock_openai_interface',4]
];
const blogRepo='Fyf_blog';
// 展示上次核实的公开数字。更新失败时仍可在 GitHub 查看和加星。
const initialStars={Fyf_blog:7,OrbiGate:0,agent_test_platform:0,mock_openai_interface:0};
const counts=new Map(), fetching=new Set();
const ttl=30*60*1000;
const formatStars=new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1});

function starLink(repo,name){
 const label=`在 GitHub 给${name==='本站'?'本站':' '+name+' '}加 Star（新标签页）`;
 return `<a class="repo-star" data-repo="${repo}" href="${github}/${repo}#star-button" target="_blank" rel="noopener noreferrer" aria-label="${label}" title="${label}">
   ${repo===blogRepo?ghLogo:icon('star',16)}<span class="star-label">Star</span><span class="star-count">${formatStars.format(initialStars[repo])}</span></a>`;
}
function projectRow([name,summary,repo,number]){
 return `<article class="project">
    ${cover({number})}
    <h3><a class="repo-link" href="${github}/${repo}" target="_blank" rel="noopener noreferrer" aria-label="在 GitHub 查看 ${name}（新标签页）">${name}${icon('external',17)}</a></h3>
    ${starLink(repo,name)}
    <p>${summary}</p>
   </article>`;
}
function displayStars(repo,count){
 for(const a of $$('.repo-star[data-repo="'+repo+'"]')){
   const value=$('.star-count',a);
   value.textContent=formatStars.format(count);
   const label=a.getAttribute('aria-label').split('，Star 数')[0];
   a.title=label+'，Star 数 '+count;
   a.setAttribute('aria-label',a.title);
 }
}
async function updateStars(repo,force=false){
 if(!Object.hasOwn(initialStars,repo))return;
 const key='stars-'+repo;
 if(!counts.has(repo)){
   try{
     const entry=JSON.parse(store.get(key));
     if(Number.isSafeInteger(entry?.count)&&entry.count>=0&&Number.isFinite(entry.time))counts.set(repo,entry);
   }catch{}
 }
 const last=counts.get(repo);
 if(last)displayStars(repo,last.count);
 if(fetching.has(repo)||(!force&&last&&Date.now()-last.time<ttl))return;
 fetching.add(repo);
 try{
   const res=await fetch('https://api.github.com/repos/'+owner+'/'+repo,{
     credentials:'omit',referrerPolicy:'no-referrer',cache:force?'reload':'default',signal:AbortSignal.timeout(6000)
   });
   if(!res.ok)return;
   const {stargazers_count:count}=await res.json();
   if(!Number.isSafeInteger(count)||count<0)return;
   const entry={count,time:Date.now()};
   counts.set(repo,entry);
   store.set(key,JSON.stringify(entry));
   displayStars(repo,count);
 }catch{
   // 匿名接口限流或网络不可用时，保留上次的计数。
 }finally{fetching.delete(repo)}
}
function refreshStars(){
 const repos=new Set($$('.repo-star').map(a=>a.dataset.repo));
 for(const repo of repos)updateStars(repo);
}
const compactHeader=matchMedia('(max-width:780px)');
const template=document.createElement('template');
template.innerHTML=starLink(blogRepo,'本站');
const blogStar=template.content.firstElementChild;
function placeBlogStar(){
 if(!compactHeader.matches) $('.tools').prepend(blogStar);
 else if($('.author-links')) $('.author-links').append(blogStar);
 else $('.footer button').before(blogStar);
}
compactHeader.addEventListener('change',placeBlogStar);
let returningFrom;
document.addEventListener('click',event=>{
 const a=event.target.closest('.repo-star');
 if(a)returningFrom=a.dataset.repo;
});
window.addEventListener('focus',()=>{
 if(!returningFrom)return;
 const repo=returningFrom;
 returningFrom=null;
 updateStars(repo,true);
});

function profile(){
 document.title='云飞 · 个人主页';
 app.innerHTML=`<section class="hero personal"><div class="wrap intro">
   <h1>你好，我是云飞${star}</h1>
   <p>我做软件测试，<br>也给自己写趁手的工具。</p>
 </div></section>
 <div class="wrap home-content">
   <div class="biography">
    <section class="story">
      <h2>关于我</h2>
      <p>我对那些「只出现过一次」的问题格外好奇。做 Web 安全测试时，我可以回放同一条请求。换成 AI 应用，连模型的回答都可能每次不一样。</p>
      <p>比如，同一句话一次发完，和拆成几十段慢慢发，聊天窗口最后显示的内容会一样吗？我用 Go 写了个模拟服务，把回答固定下来，每次发几个字都能自己定。</p>
      <p>这些笔记也是写给几个月后的自己看的。再遇到同一个报错，我想记得该改哪一行，也想记得当时是怎么找到它的。</p>
      <div class="author-links"><a class="github" href="${github}" target="_blank" rel="noopener noreferrer">${ghLogo}GitHub <span>@${owner}</span></a></div>
    </section>
    <section class="work">
      <div class="projects-head"><h2>我的项目</h2><a href="${github}?tab=repositories" target="_blank" rel="noopener noreferrer">全部项目 ${icon("external",16)}</a></div>
      ${projects.map(projectRow).join('')}
    </section>
   </div>
   <section class="recommend">
     <div class="recommend-head"><h2>精选文章</h2><a href="#/posts">全部文章 <span>${posts.length}</span></a></div>
     <div class="articles grid">${['deepseek-vision','vllm-nvml','pcie-40g'].map(id=>byId.get(id)).filter(Boolean).map(card).join('')}</div>
   </section>
 </div>`;
}
function layoutToggle(){
 return `<div class="switch" role="group" aria-label="显示方式">${['grid','list'].map(v=>{
  const label=v==='grid'?'卡片视图':'列表视图';
  return `<button data-view="${v}" class="icon-btn" aria-label="${label}" title="${label}" aria-pressed="${v===view}">${icon(v,19)}</button>`;
 }).join('')}</div>`;
}
function categoryBar(current,pageName,allowView=true){
 return `<div class="filters">
    <nav aria-label="文章分类" class="categories">${cats.map((c,i)=>`<a aria-label="${c}" href="${listURL(pageName,i)}" ${current===i?'aria-current="true"':''}>${i===3?'<span>系统</span>运维':c.slice(0,2)+'<span>'+c.slice(2)+'</span>'}</a>`).join('')}</nav>
    ${allowView?layoutToggle():''}
  </div>`;
}
function listURL(pageName,cat=0,page=1,tag=''){
 const query = new URLSearchParams();
 if(tag)query.set('tag',tag);
 else if(cat)query.set('category',cat);
 if(page>1)query.set('page',page);
 return '#/'+(pageName==='home'?'posts':pageName)+(query.size?'?'+query:'');
}
function pagination(count,current,pageName,cat,tag){
 if(count<=1)return '';
 const link=(page,caption)=>`<a ${current===page?'aria-current="page"':''} href="${listURL(pageName,cat,page,tag)}">${caption}</a>`;
 return `<nav class="pages" aria-label="分页">${current>1?link(current-1,'上一页'):''}${Array.from({length:count},(_,i)=>link(i+1,i+1)).join('')}${current<count?link(current+1,'下一页'):''}</nav>`;
}
function renderList(pageName,cat,num,tag){
 const home=pageName==='home',archive=pageName==='archive';
 const collection=pageName==='saved'?posts.filter(p=>saved.has(p.id)):posts;
 const selected=tag?collection.filter(p=>p.tags.includes(tag)):cat?collection.filter(p=>p.category===cats[cat]):collection;
 // Preserve the page boundaries in links shared from the old tag index.
 const size=tag?8:pageSize;
 const pages=Math.ceil(selected.length/size), page=Math.min(Math.max(1,num),pages||1);
 let content='';
 if(archive){
  const months=new Map();
  for(const p of selected){
   const stamp=p.date.slice(0,7);
   if(!months.has(stamp))months.set(stamp,[]);
   months.get(stamp).push(p);
  }
  content=`<div class="timeline">${[...months].map(([stamp,group])=>`<section>
    <h2>${stamp.slice(0,4)} 年 ${Number(stamp.slice(-2))} 月</h2>
    ${group.map(p=>`<article class="entry"><time>${p.date.slice(-5)}</time>${badge(p)}<a href="${postURL(p)}">${escape(p.title)}</a>${bookmark(p)}</article>`).join('')}
  </section>`).join('')}</div>`;
 }else if(selected.length){
  content=`<div class="articles ${view}">${selected.slice((page-1)*size,page*size).map(card).join('')}</div>${pagination(pages,page,pageName,cat,tag)}`;
 }else if(tag){
  content='<div class="empty"><h2>没有匹配这个标签的文章</h2><a href="#/posts">浏览全部文章</a></div>';
 }else{
  content=`<div class="empty">${icon('bookmark',40)}<h2>${cat?'这个分类还没有收藏':'还没有收藏文章'}</h2><p>点击文章旁的书签，就能在这里找到它。</p><a href="${listURL('home',cat)}">浏览文章</a></div>`;
 }
 const title=archive?'文章归档':'我的收藏';
 document.title=home?(tag?tag+' · '+site:site):title+' · '+site;
 app.innerHTML=`${home?hero:''}<section class="wrap shelf ${home?'':'subpage'}">
 ${home?'':`<div class="sectiontitle"><h1>${title}</h1><span>${selected.length} 篇</span></div>${archive?'':'<p class="saving-info">收藏保存在当前浏览器中。</p>'}`}
 ${categoryBar(cat,pageName,!archive)}
 ${content}</section>`;
 const strip=$('.categories');
 const fade=()=>strip.classList.toggle('overflow-end',strip.scrollWidth-strip.clientWidth-strip.scrollLeft>2);
 strip.addEventListener('scroll',fade,{passive:true});
 $('.categories [aria-current]')?.scrollIntoView({block:'nearest',inline:'center'});
 fade();
}
function contents(p){
 return p.toc.map(o=>`<button data-jump="${o.anchor}" title="${escape(o.title)}">${escape(o.title)}</button>`).join('');
}
function reader(p){
 document.title=p.title+' · '+site;
 const nav=contents(p);
 const distance=q=>Math.abs(chronology.get(q)-chronology.get(p));
 const neighbors=posts.filter(q=>q!==p)
   .sort((a,b)=>Number(b.category===p.category)-Number(a.category===p.category)||distance(a)-distance(b))
   .slice(0,2).sort((a,b)=>chronology.get(a)-chronology.get(b));
 app.innerHTML=`<div class="reader wrap">
   <div class="read-actions">
    <a class="return" href="${escape(lastShelf||'#/posts')}" data-return>${icon('back',17)}返回${lastShelf==='#/'?'首页':lastShelf.startsWith('#/archive')?'归档':lastShelf.startsWith('#/saved')?'收藏':'文章列表'}</a>
    <button class="toc-button" aria-expanded="false" aria-controls="chapters">${icon('menu',18)}目录</button>
   </div>
   <div class="columns">
     <article class="paper">
       <header class="paper-head"><h1>${escape(p.title)}</h1><div>${meta(p)}${bookmark(p)}</div></header>
       <div class="prose">${p.html}</div>
       <div class="keywords">${p.tags.map(t=>`<button data-keyword="${escape(t)}"># ${escape(t)}</button>`).join('')}</div>
       <div class="nearby"><h2>继续阅读</h2>${neighbors.map(q=>`<a href="${postURL(q)}">${cover(q)}<strong>${escape(q.title)}</strong></a>`).join('')}</div>
     </article>
     <aside id="chapters"><h2>${icon('menu',18)}文章目录</h2><nav>${nav}</nav><button data-top>回到顶部</button></aside>
   </div></div>`;
}
let lastShelf='', current='', sections=[], previousActive='', pendingScroll=false;
const offsets = new Map();
history.scrollRestoration='manual';
// The previous HashRouter used /posts/<slug> and a separate /about page.
function canonicalHash(hash){
 const path=hash.slice(1).split(/[?#]/,1)[0].replace(/\/+$/,'');
 if(path==='/about')return '#/';
 if(!path.startsWith('/posts/'))return hash;
 let slug;
 try{slug=decodeURIComponent(path.slice(7))}catch{return '#/posts'}
 const p=bySlug.get(slug)||byId.get(slug);
 return p?postURL(p):'#/posts';
}
function render(restore=false){
 const original=location.hash||'#/', hash=canonicalHash(original);
 if(hash!==original)history.replaceState(history.state,'',hash);
 const [path,query]=hash.slice(2).split('?'), params=new URLSearchParams(query);
 const pageName=!path?'profile':['archive','saved'].includes(path)?path:'home';
 const tag=path==='posts'||path==='posts/'?params.get('tag')||'':'';
 const cat=Number(params.get('category'))||0, page=parseInt(params.get('page'),10)||1;
 const p=path.startsWith('post/')?byId.get(path.slice(5)):null;
 const leftArticle=current.startsWith('#/post/');
 if(current)offsets.set(current,window.scrollY);
 if(!leftArticle&&current)lastShelf=current;
 if(!p)lastShelf=hash;
 current=hash;
 $$('dialog[open]').forEach(d=>d.close());
 $$('[data-section]').forEach(a=>a.dataset.section===pageName?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'));
 document.body.classList.toggle('reading',!!p);
 if(p)reader(p);else if(pageName==='profile')profile();else renderList(pageName,tag?category(tag):(cats[cat]?cat:0),page,tag);
 placeBlogStar();
 refreshStars();
 sections=$$('.prose h2');
 previousActive='';
 const fallback=(!p&&pageName==='home'&&(page>1||(!leftArticle&&restore==='page')))?$('.shelf').offsetTop-$('.topbar').offsetHeight:0;
 const destination=(restore===true||leftArticle&&!p)?offsets.get(hash)??fallback:fallback;
 app.focus({preventScroll:true});
 window.scrollTo({top:destination,behavior:'instant'});
 updateScroll();
}
function updateScroll(){
 pendingScroll=false;
 if(!sections.length){$('#progress').style.transform='scaleX(0)';return}
 const progress=Math.min(1,Math.max(0,(innerHeight-$('.prose').getBoundingClientRect().top)/$('.prose').offsetHeight));
 $('#progress').style.transform='scaleX('+progress+')';
 let active=sections[0].id;
 for(const el of sections){if(el.getBoundingClientRect().top>135)break;active=el.id}
 if(active!==previousActive){
  previousActive=active;
  const btn=$('[data-jump="'+active+'"]');
  $$('#chapters nav button').forEach(b=>b.classList.toggle('here',b===btn));
  const nav=$('#chapters nav');
  if(btn && (btn.offsetTop<nav.scrollTop||btn.offsetTop+btn.offsetHeight>nav.scrollTop+nav.clientHeight))nav.scrollTop=btn.offsetTop-40;
 }
}
window.addEventListener('scroll',()=>{if(!pendingScroll){pendingScroll=true;requestAnimationFrame(updateScroll)}},{passive:true});

const dialog=$('#lookup'), input=$('#finder input'), results=$('.results');
const zoom=$('#zoom');
const clean=s=>s.toLocaleLowerCase().trim();
let searchData;
function search(){
 const terms=clean(input.value).split(/\s+/).filter(Boolean);
 if(!searchData)searchData=posts.map(p=>({
   p,title:clean(p.title),tags:clean(p.tags.join(' ')),all:clean(p.title+' '+p.tags.join(' ')+' '+p.summary+' '+p.html.replace(/<[^>]+>/g,''))
 }));
 const list=terms.length?searchData.filter(s=>terms.every(t=>s.all.includes(t))).sort((a,b)=>score(b)-score(a)).map(d=>d.p):posts.slice(0,5);
 function score(d){return terms.reduce((n,t)=>n+(d.title.includes(t)?5:d.tags.includes(t)?3:1),0)}
 results.innerHTML=`<h2>${terms.length?'找到 '+list.length+' 篇文章':'最近发布'}</h2>${list.map(p=>`<a href="${postURL(p)}"><span>${p.category} · ${p.date}</span><strong>${escape(p.title)}</strong></a>`).join('')||'<p>换一个关键词试试</p>'}`;
 results.scrollTop=0;
}
function openSearch(value=''){
 input.value=value;
 search();
 dialog.showModal();
 input.focus();
}
input.addEventListener('input',search);
$('#finder').onsubmit=e=>{e.preventDefault();$('.results a')?.click()};
$('#search').innerHTML=$('#search-symbol').innerHTML=icon('search',22);
$('#search').onclick=()=>openSearch();
$$('[data-close]').forEach(b=>{b.innerHTML=icon('close');b.onclick=()=>b.closest('dialog').close()});
dialog.onclick=e=>{if(e.target===dialog||e.target.closest('a'))dialog.close()};
function preview(img){
 const target=$('img',zoom);
 target.src=img.src;target.alt=img.alt;
 zoom.classList.remove('full');
 zoom.showModal();
}
zoom.addEventListener('click',e=>{
 if(e.target.tagName==='IMG'){
   zoom.classList.toggle('full');
 }else zoom.close();
});
function showMode(){
 const dark=root.dataset.theme==='dark', btn=$('#theme');
 btn.innerHTML=icon(dark?'sun':'moon',22);
 btn.title=dark?'切换到浅色模式':'切换到深色模式';
 btn.setAttribute('aria-label',btn.title);
 $('meta[name="theme-color"]').content=dark?'#141e32':'#ffffff';
}
$('#theme').onclick=()=>{
 root.dataset.theme=root.dataset.theme==='dark'?'light':'dark';
 store.set('mode',root.dataset.theme);
 showMode();
};
function toggleMark(btn){
 const id=btn.dataset.save, adding=!saved.has(id);
 if(adding)saved.add(id);else saved.delete(id);
 const ok=store.set('saved',JSON.stringify([...saved]));
 if(current.startsWith('#/saved'))render(true);
 else{
   btn.setAttribute('aria-pressed',String(adding));
   btn.title=adding?'取消收藏':'收藏文章';btn.setAttribute('aria-label',btn.title);
 }
 toast(!ok?'浏览器存储不可用，收藏仅在本次浏览中有效':adding?'已加入收藏':'已取消收藏');
}
function showContents(yes){
 $('.toc-button')?.setAttribute('aria-expanded',String(yes));
 $('#chapters')?.classList.toggle('show',yes);
}

document.addEventListener('click',async e=>{
 const button=e.target.closest('button'), a=e.target.closest('a');
 if(a && a.getAttribute('href')?.startsWith('#/')&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){
   const href=a.getAttribute('href');
   const changePage=!!a.closest('.pages');
   if(href===current){
    e.preventDefault();
    if(!a.closest('.categories'))scrollTo({top:0,behavior:'instant'});
   }else if(changePage||a.closest('.categories')){
    e.preventDefault();
    const filter=!!a.closest('.categories');
    const y=scrollY;
    history.pushState(null,'',href);
    render(changePage?'page':false);
    if(filter)window.scrollTo({top:Math.min(y,$('.shelf').offsetTop-$('.topbar').offsetHeight),behavior:'instant'});
   }
 }
 if(!e.target.closest('#chapters,.toc-button'))showContents(false);
 if(e.target.matches('.prose img'))preview(e.target);
 if(!button)return;
 const d=button.dataset;
 if('top' in d){showContents(false);scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}
 if(d.view){
   view=d.view;store.set('view',view);
   if($('.articles'))$('.articles').className='articles '+view;
   $$('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===view)));
 }
 if(d.save)toggleMark(button);
 if(d.keyword)openSearch(d.keyword);
 if(button.matches('.toc-button'))showContents(button.getAttribute('aria-expanded')!=='true');
 if(d.jump){
  showContents(false);
  document.getElementById(d.jump).scrollIntoView({block:'start'});
 }
 if('copy' in d){
  const code=button.closest('.snippet').querySelector('code');
  try{await navigator.clipboard.writeText(code.textContent);button.textContent='已复制'}
  catch{
   const selection=window.getSelection();selection.removeAllRanges();selection.selectAllChildren(code);
   button.textContent=document.execCommand('copy')?'已复制':'已选中';
  }
  setTimeout(()=>button.textContent='复制',1800);
 }
});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape')showContents(false);
 if(zoom.open)return;
 if(dialog.open){
   if(['ArrowDown','ArrowUp'].includes(e.key)){
    e.preventDefault();
    const list=$$('.results a'), i=list.indexOf(document.activeElement);
    if(e.key==='ArrowUp'&&i<=0)input.focus();
    else list[Math.min(list.length-1,i+(e.key==='ArrowDown'?1:-1))]?.focus();
   }
   return;
 }
 if((e.key==='/'&&!e.ctrlKey&&!e.metaKey)||((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k')){
   e.preventDefault();openSearch();
 }
 if(['Enter',' '].includes(e.key)&&e.target.matches('.prose img')){e.preventDefault();preview(e.target)}
});
window.addEventListener('hashchange',()=>render(true));
showMode();
render();
})();
