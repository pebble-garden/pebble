import { expect, it } from 'vitest';
import { interestAdditionProblem, interestSelectionProblem, interestCounts } from '../../../shared/interests';
import { ProfileSchema, SaveProfileSchema } from '../../../shared/profile';
import { profileFixture } from './complete-profile-fixture';
import { editableProfile } from '../../src/features/account/account-client';

const profile = editableProfile(profileFixture);
it.each([
  ['Coffee'],
  ['Ceramics'],
  ['Custom one', 'Custom two'],
  ['Coffee', 'Custom one', 'Custom two'],
  ['Coffee', 'Art', 'Music'],
  ['Coffee', 'Art', 'Music', 'Outdoors', 'Gaming'],
  ['Coffee', 'Art', 'Music', 'Custom one', 'Custom two'],
])('accepts one or more premade or custom interests within the caps: %j', (...interests) => {
  expect(interestSelectionProblem(interests)).toBe('');
  expect(SaveProfileSchema.safeParse({ ...profile, interests }).success).toBe(true);
});
it.each([
  ['   '],
  ['x'.repeat(121)],
  ['Coffee', 'Art', 'Music', 'Food', 'Gaming', 'Movies'],
  ['Coffee', 'Art', 'Custom one', 'Custom two', 'Custom three'],
  ['Coffee', 'Coffee', 'Art'],
])('rejects invalid, duplicate or excess interests: %j', (...interests) => {
  expect(interestSelectionProblem(interests)).not.toBe('');
  expect(SaveProfileSchema.safeParse({ ...profile, interests }).success).toBe(false);
});
it('requires interests for matching setup', () => {
  expect(interestSelectionProblem([])).toBe('Choose at least one interest.');
});
it('saves a profile without interests but never reads old saved labels as corrupt data', () => {
  expect(SaveProfileSchema.safeParse({ ...profile, interests: [] }).success).toBe(true);
  const old = { ...profileFixture, interests: ['Coffee', 'Art', 'Music', 'Food', 'Gaming', 'Movies'] };
  expect(ProfileSchema.safeParse(old).success).toBe(true);
  expect(SaveProfileSchema.safeParse({ ...profile, interests: old.interests }).success).toBe(false);
});
it('bounds additions while leaving all five slots available for provided choices', () => {
  expect(interestAdditionProblem('Custom three', ['Coffee', 'Art', 'Custom one', 'Custom two'])).toContain('2 custom');
  expect(interestAdditionProblem('Music', ['Coffee', 'Art', 'Custom one', 'Custom two'])).toBe('');
  expect(interestAdditionProblem('Outdoors', ['Coffee', 'Art', 'Music', 'Custom one', 'Custom two'])).toContain('5 interests');
  expect(interestAdditionProblem('Coffee', ['Coffee', 'Art', 'Music'])).toContain('already selected');
  expect(interestCounts(['Coffee', 'Art', 'Music', 'Custom one', 'Custom two'])).toEqual({ provided: 3, custom: 2 });
});
