import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { timeline } from '../../src/scene/timeline.ts';
import { scoreShelf } from '../../scripts/film-shelf.mjs';

test('film loops and builds the example shelf before its picks', () => {
  assert.deepEqual(timeline(0), timeline(24));
  assert.equal(timeline(5).shelf, 0);
  assert.equal(timeline(11).shelf, 1);
  assert.equal(timeline(11).picks, 0);
  assert.equal(timeline(20).reason, 1);
});
test('the locked scorer reproduces every film pick and explanation', async () => {
  assert.deepEqual(await scoreShelf(), JSON.parse(await readFile(new URL('../../src/data/film-shelf.json', import.meta.url))));
});

test('place names stay within the frame and clear previously placed labels', async () => {
  const T=await import('three');
  const {placeLabel}=await import('../../src/scene/labels.ts');
  const camera=new T.PerspectiveCamera(36,1.6,.1,100);camera.position.z=10;camera.updateMatrixWorld();
  const occupied=[];
  for(let i=0;i<6;i++){
    const g=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(new Float32Array(6),3));
    const name={sprite:new T.Sprite(),line:new T.Line(g),aspect:4};
    placeLabel(name,new T.Vector3(0,0,0),camera,320,200,1,occupied);
  }
  assert.ok(occupied.length>0 && occupied.length<6);
  for(const [i,a] of occupied.entries()) {
    assert.ok(a.x>=0 && a.y>=0 && a.x+a.w<=320 && a.y+a.h<=200);
    for(const b of occupied.slice(i+1))assert.ok(a.x+a.w<=b.x || b.x+b.w<=a.x || a.y+a.h<=b.y || b.y+b.h<=a.y);
  }
});
