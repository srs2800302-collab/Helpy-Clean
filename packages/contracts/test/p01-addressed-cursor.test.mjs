import assert from 'node:assert/strict';
import test from 'node:test';
import {addressedCursorStart,anchoredAddressedCursorStart,parseAddressedCursor,formatAddressedCursor,formatAnchoredAddressedCursor,isAddressedGeneration,isApiQueryValue} from '../dist/src/index.js';
test('P01 generation cursor uses existing wire shape and rejects malformed/unsafe cursor values',()=>{
  assert.equal(addressedCursorStart,'g1');
  assert.deepEqual(parseAddressedCursor('00042'),{generation:null,sequence:42});
  for(const generation of ['initial','f'.repeat(32)])for(const sequence of [0,42,Number.MAX_SAFE_INTEGER]){
    const encoded=formatAddressedCursor(generation,sequence);
    assert.deepEqual(parseAddressedCursor(encoded),{generation,sequence});
    assert.ok(isApiQueryValue({type:'addressed_updates',after:encoded,events:[]}));
  }
  for(const value of [null,'','g1','g1.initial.-1','g1.initial.00','g1.initial.9007199254740992','g1.initial.1\n','1\n','g1.unknown.2','g1.initial.1.2'])assert.equal(parseAddressedCursor(value),null,String(value));
  assert.equal(isAddressedGeneration('a'.repeat(32)+'\n'),false);
  assert.throws(()=>formatAddressedCursor('unknown',1),RangeError);
  assert.throws(()=>formatAddressedCursor('initial',-1),RangeError);
});

test('R7 cursor can explicitly reset at the same admission and sequence',()=>{
  const anchor='e'.repeat(64),generation='initial',sequence=8;
  assert.equal(anchoredAddressedCursorStart,'g2');
  const cursor=formatAnchoredAddressedCursor(generation,sequence,anchor,true);
  assert.deepEqual(parseAddressedCursor(cursor),{generation,sequence,anchor,reset:true});
  assert.ok(isApiQueryValue({type:'addressed_updates',after:cursor,events:[]}));
  for(const value of [cursor+'\n',cursor.slice(0,-1),cursor.replace('e'.repeat(64),'A'.repeat(64))])assert.equal(parseAddressedCursor(value),null);
});
