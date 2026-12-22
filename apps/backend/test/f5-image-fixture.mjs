import fixture from '../../../packages/contracts/fixtures/f5-image.json' with { type: 'json' };
export const syntheticPng = Buffer.from(fixture.base64, 'base64');
