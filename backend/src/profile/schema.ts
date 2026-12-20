import { sql } from 'drizzle-orm'
import { bigint, boolean, check, date, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core'
import type { ProfilePrompt } from '../../../shared/profile-prompts.js'
import { createdAt, revision, updatedAt, userRef } from '../db/columns.js'

// A user has a profile once they have finished onboarding's first step, and none before it.

const AUDIENCES = sql`('both', 'friends', 'dating')`

export const profiles = pgTable('profiles', {
  userId: userRef().primaryKey(),
  // New and changed names are lower case, 3 to 30 of [a-z0-9._]. Names chosen before that rule
  // keep their case and spaces until their owner changes them.
  username: text('username').notNull(),
  displayName: text('display_name').notNull(),
  bio: text('bio'),
  // Null only on profiles started before a birthday was required. Such a profile is not onboarded.
  birthdate: date('birthdate'),
  city: text('city'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, table => [
  // One name per person whatever its case.
  uniqueIndex('profiles_username_lower_index').on(sql`lower(${table.username})`),
  check('profiles_username_check', sql`char_length(${table.username}) between 1 and 80 and ${table.username} !~ '^\\s|\\s$'`),
  check('profiles_display_name_check', sql`char_length(${table.displayName}) between 1 and 120 and ${table.displayName} !~ '^\\s|\\s$'`),
  check('profiles_bio_check', sql`char_length(${table.bio}) <= 1000`),
  check('profiles_city_check', sql`char_length(${table.city}) between 1 and 120 and ${table.city} !~ '^\\s|\\s$'`),
])

// The interests a user picked, in the order they were added.
export const profileInterests = pgTable('profile_interests', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: userRef(),
  label: text('label').notNull(),
  createdAt: createdAt(),
}, table => [
  uniqueIndex('profile_interests_user_label_index').on(table.userId, table.label),
  check('profile_interests_label_check', sql`char_length(${table.label}) between 1 and 120 and ${table.label} !~ '^\\s|\\s$'`),
])

// Education, occupation and languages, each with the owner's choice to show it to other people.
export const profileDetails = pgTable('profile_details', {
  userId: userRef().primaryKey(),
  revision: revision(),
  education: text('education').notNull().default(''),
  occupation: text('occupation').notNull().default(''),
  languages: text('languages').array().notNull().default(sql`'{}'`),
  showEducation: boolean('show_education').notNull().default(false),
  showOccupation: boolean('show_occupation').notNull().default(false),
  showLanguages: boolean('show_languages').notNull().default(false),
}, table => [
  check('profile_details_revision_check', sql`${table.revision} >= 0`),
  check('profile_details_education_check', sql`char_length(${table.education}) <= 120`),
  check('profile_details_occupation_check', sql`char_length(${table.occupation}) <= 120`),
  check('profile_details_languages_check', sql`cardinality(${table.languages}) <= 12`),
])

// How a profile is presented: which interest leads, who sees each detail, the Garden item on
// show, the prompts answered, and the bio Dating shows in place of the main one.
export const profileCustomizations = pgTable('profile_customizations', {
  userId: userRef().primaryKey(),
  revision: revision(),
  interestOrder: text('interest_order').array().notNull().default(sql`'{}'`),
  educationAudience: text('education_audience').notNull().default('both'),
  occupationAudience: text('occupation_audience').notNull().default('both'),
  languagesAudience: text('languages_audience').notNull().default('both'),
  gardenItem: text('garden_item'),
  prompts: jsonb('prompts').$type<ProfilePrompt[]>().notNull().default([]),
  datingBio: text('dating_bio'),
  updatedAt: updatedAt(),
}, table => [
  check('profile_customizations_revision_check', sql`${table.revision} >= 0`),
  check('profile_customizations_interest_order_check', sql`cardinality(${table.interestOrder}) <= 5`),
  check('profile_customizations_education_audience_check', sql`${table.educationAudience} in ${AUDIENCES}`),
  check('profile_customizations_occupation_audience_check', sql`${table.occupationAudience} in ${AUDIENCES}`),
  check('profile_customizations_languages_audience_check', sql`${table.languagesAudience} in ${AUDIENCES}`),
  check('profile_customizations_prompts_check', sql`jsonb_typeof(${table.prompts}) = 'array'`),
  check('profile_customizations_dating_bio_check', sql`char_length(${table.datingBio}) between 1 and 1000`),
])
