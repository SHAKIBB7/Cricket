import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
const read=(f:string)=>readFileSync(join(process.cwd(),f),'utf8');
describe('blank page fail-safes 2026-12-21',()=>{
 it('tournaments timedOut renders error card not empty branch',()=>{
   const s=read('src/app/tournaments/page.tsx');
   expect(s).toContain('(timedOut && loading)');
 });
 it('list pages fall through past empty loading branch on timedOut',()=>{
   for(const f of ['src/app/teams/page.tsx','src/app/players/page.tsx','src/app/matches/history/page.tsx'])
     expect(read(f)).toContain('loading && !timedOut');
 });
 it('Reveal force-settles to show',()=>{
   expect(read('src/components/motion/Reveal.tsx')).toContain("controls.set('show')");
 });
 it('PageTransition force-settles and blank watchdog reloads once',()=>{
   const s=read('src/components/layout/PageTransition.tsx');
   expect(s).toContain("controls.set('animate')");
   expect(s).toContain('csp_blank_recovery:');
 });
});
