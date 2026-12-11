import { describe, expect, it } from 'vitest';
import { loginUrl } from './api';

describe('loginUrl', () => {
  it('returns to the current page after login', () => {
    expect(loginUrl('/')).toBe('/auth/login');
    expect(loginUrl('/lists/inbox?x=1')).toBe('/auth/login?redirect_to=%2Flists%2Finbox%3Fx%3D1');
  });
});
