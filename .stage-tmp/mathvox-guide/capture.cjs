
const {chromium}=require(process.env.USERPROFILE+'/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core');
const dir='.stage-tmp/mathvox-guide', base='https://math-vox.vercel.app/';
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.LOCALAPPDATA+'/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 try{
 const c=await browser.newContext({viewport:{width:1280,height:950},deviceScaleFactor:1.5,colorScheme:'light',permissions:['clipboard-read','clipboard-write']});
 const p=await c.newPage();
 p.on('pageerror',e=>console.log('PAGE ERROR',e.message));
 const go=async(path='')=>{await p.goto(base+path,{waitUntil:'networkidle'});await p.evaluate(()=>document.fonts.ready);};
 const L=s=>p.locator(s);
 const snap=async(n,s)=>{const path=dir+'/'+n+'.png'; if(s)await L(s).first().screenshot({path,animations:'disabled',timeout:10000});else await p.screenshot({path,animations:'disabled'});console.log('captured',n);};
 const click=async s=>L(s).first().click();
 const eq=async v=>{await click('#tab-latex');await L('#latex-input').fill(v);await click('#convert');await p.waitForTimeout(550);};
 const choose=async v=>{await click('label.dest:has(input[value="'+v+'"])');await p.waitForTimeout(650);};
 const report=async(n,s)=>{console.log(n,await L(s).allTextContents());};
 await go();
 await p.waitForFunction(()=>customElements.get('math-field'));
 await snap('01-home');
 await click('#formula');
 await p.keyboard.type('x^2');
 await p.keyboard.press('Space');
 await p.keyboard.type('+4');
 console.log('typed',await L('#formula').evaluate(e=>e.value));
 await click('#clear');await snap('02-clear','#step1-heading >> xpath=..');await click('#undo-clear');
 await click('#tab-type');await click('#panel-type summary');
 await snap('03-shortcuts','#panel-type');
 await L('#formula').click({position:{x:90,y:30}});
 await p.keyboard.press('Shift+Alt+Space');
 await p.waitForTimeout(350);await snap('04-keyboard');await p.keyboard.press('Shift+Alt+Space');
 await click('#tab-latex');await L('#latex-input').fill('\\frac{x+1}{2}');
 await snap('05-latex','#panel-latex');await click('#convert');await p.waitForTimeout(850);
 await snap('06-destinations','#step2-heading >> xpath=../..');
 await snap('07-canvas','#copy >> xpath=../..');await click('#copy');
 console.log('clipboard MathML',(await p.evaluate(()=>navigator.clipboard.readText())).slice(0,80));
 await click('#share-link');const share=await p.evaluate(()=>navigator.clipboard.readText());console.log('share',share);
 await choose('word');await snap('08-word','#copy >> xpath=../..');
 await choose('svg-mathml');await snap('09-web','#copy >> xpath=../..');
 await choose('svg');await snap('10-image','#copy >> xpath=../..');
 console.log('image options',await L('#svg-size option,#svg-colors option').allTextContents());
 const [download]=await Promise.all([p.waitForEvent('download'),click('#download-svg')]);console.log('download',download.suggestedFilename());
 await choose('braille');await snap('11-braille','#copy >> xpath=../..');
 await choose('spoken-text');await snap('12-readings','#readings-compare');
 await snap('13-read-preview','#hear-heading >> xpath=../..');
 await click('details:has(label.dest-small) > summary');
 await report('tool values','label.dest-small input');
 const tool=await L('label.dest-small').last().locator('input').getAttribute('value');
 await choose(tool);await snap('14-other','#step2-heading >> xpath=../..');
 await eq('f(x)+(1,3)');await choose('math-ml');
 await report('intent options','.intent-picker select option');
 const meaning=L('.intent-picker select').first();
 if(await meaning.count()){await meaning.selectOption({index:1});await snap('15-meaning','.intent-picker');}
 await click('#tab-draw');await p.waitForTimeout(300);
 const canvas=L('#panel-draw canvas');await canvas.scrollIntoViewIfNeeded();const b=await canvas.boundingBox();
 let x=b.x+b.width*.40,y=b.y+b.height*.24;
 await p.mouse.move(x+6,y+12);await p.mouse.down();
 for(const [dx,dy] of [[14,2],[29,0],[43,8],[47,20],[39,34],[22,48],[3,65],[50,65]])await p.mouse.move(x+dx,y+dy,{steps:5});
 await p.mouse.up();
 try{await L('#draw-insert:enabled').waitFor({timeout:55000});}catch{}
 await report('draw state','#panel-draw');await snap('16-draw','#panel-draw');
 if(await L('#draw-insert').isEnabled()){await click('#draw-insert');console.log('draw inserted',await L('#formula').evaluate(e=>e.value));}
 await go('whole-page.html');
 const sample='<h2>Practice with functions</h2>\n<p>Evaluate $f(x)$ at $x=3$.</p>\n<p>Then simplify the fraction:</p>\n$$\\frac{x+1}{2}$$';
 await L('#page-input').fill(sample);await snap('17-page-input','#wp-step1 >> xpath=..');
 await click('#find-equations');await L('.eq-item').first().waitFor();await p.waitForTimeout(650);
 await report('whole page','#wp-summary');
 if(await L('.eq-item select').count())await L('.eq-item select').first().selectOption({index:1});
 await snap('18-page-review','.eq-item');await click('.eq-edit summary');
 await L('.eq-edit input').first().fill('g(t)');await snap('19-page-edit','.eq-edit');
 await click('.eq-edit button');await p.waitForTimeout(400);await click('#copy-page');
 console.log('whole page clipboard',(await p.evaluate(()=>navigator.clipboard.readText())).slice(0,220));
 await snap('20-page-copy','#wp-step3 >> xpath=..');
 await go('help.html');await snap('21-help');
 await go('privacy.html');await click('#theme-toggle');await click('#dyslexia-toggle');await snap('22-privacy');
 const mobile=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true,colorScheme:'light'});
 const m=await mobile.newPage();await m.goto(base,{waitUntil:'networkidle'});await m.screenshot({path:dir+'/23-mobile.png'});
 await go(share.replace(base,''));console.log('share restored',await L('#formula').evaluate(e=>e.value));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
