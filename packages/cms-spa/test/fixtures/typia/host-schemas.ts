import type { FragmentEditable, PageEditable } from '@conloca/content-api-client';
import typia, { type tags } from 'typia';
import { defineHostSchema } from '../../../src/host-schema.js';

/**
 * Host schemas exactly as a site authors them: a TypeScript type plus the
 * generated validator and JSON Schema metadata for it. The Bun test preload
 * runs the native Typia transform over this directory, so every value here is
 * compiler output — the same code a host build ships.
 */

export interface BlogFields {
  /** Byline shown on cards */
  author?: string;
  date?: string;
  excerpt?: string & tags.MaxLength<300>;
  featuredImage?: string;
  tags?: string[];
}

export const articleFields = defineHostSchema<BlogFields>({
  validate: typia.createValidate<BlogFields>(),
  metadata: typia.json.schema<BlogFields>(),
});

interface SidebarBadge {
  text: string;
  variant: 'default' | 'note' | 'tip' | 'caution' | 'danger' | 'success';
}

export interface StarlightFields {
  title: string;
  description?: string & tags.MaxLength<160>;
  template?: 'doc' | 'splash';
  draft?: boolean;
  editUrl?: (string & tags.Format<'url'>) | boolean;
  sidebar?: { label?: string; order?: number; hidden?: boolean; badge?: string | SidebarBadge };
}

export const starlightFields = defineHostSchema<StarlightFields>({
  validate: typia.plain.createValidatePrune<StarlightFields>(),
  metadata: typia.json.schema<StarlightFields>(),
});

export interface ProfileFields {
  heroImage?: string;
  featured: boolean;
  order?: number;
  audience: 'dev' | 'ops';
  readingTime: number | null;
  relatedSlugs?: string[];
  reviewedAt?: Date;
  contact?: string & tags.Format<'email'>;
  homepage?: string & tags.Format<'url'>;
  rating?: number & tags.Type<'int32'> & tags.Minimum<1> & tags.Maximum<5>;
  badge?: SidebarBadge;
}

export const profileFields = defineHostSchema<ProfileFields>({
  validate: typia.createValidate<ProfileFields>(),
  metadata: typia.json.schema<ProfileFields>(),
});

export interface PublishedAtFields {
  /** When this goes live */
  publishedAt?: string & tags.Format<'date-time'>;
}

export const publishedAtFields = defineHostSchema<PublishedAtFields>({
  validate: typia.createValidate<PublishedAtFields>(),
  metadata: typia.json.schema<PublishedAtFields>(),
});

/** Generated metadata for the content-api shapes the CMS's own form records stand for. */
export const pageEditableMetadata = typia.json.schema<PageEditable>();
export const fragmentEditableMetadata = typia.json.schema<FragmentEditable>();

/** A site schema that owns the page title (coreFields `minimal`/`none`). */
export interface TitleFields {
  title: string;
}

export const titleFields = defineHostSchema<TitleFields>({
  validate: typia.createValidate<TitleFields>(),
  metadata: typia.json.schema<TitleFields>(),
});

export interface AuthorFields {
  author?: string;
}

export const authorFields = defineHostSchema<AuthorFields>({
  validate: typia.createValidate<AuthorFields>(),
  metadata: typia.json.schema<AuthorFields>(),
});

export interface AuthorImageFields {
  author?: string;
  featuredImage?: string;
}

export const authorImageFields = defineHostSchema<AuthorImageFields>({
  validate: typia.createValidate<AuthorImageFields>(),
  metadata: typia.json.schema<AuthorImageFields>(),
});

/** A data collection's entry fields. */
export interface BioFields {
  bio?: string;
}

export const bioFields = defineHostSchema<BioFields>({
  validate: typia.createValidate<BioFields>(),
  metadata: typia.json.schema<BioFields>(),
});

/** A data collection's entry fields, one of them required and one with a format. */
export interface RequiredBioFields {
  name: string;
  email?: string & tags.Format<'email'>;
}

export const requiredBio = defineHostSchema<RequiredBioFields>({
  validate: typia.createValidate<RequiredBioFields>(),
  metadata: typia.json.schema<RequiredBioFields>(),
});

/** {@link requiredBio} behind a pruning validator, the scaffold's default, which drops undeclared keys. */
export const prunedRequiredBio = defineHostSchema<RequiredBioFields>({
  validate: typia.plain.createValidatePrune<RequiredBioFields>(),
  metadata: typia.json.schema<RequiredBioFields>(),
});

/** Each field documents itself; the comment is the help text the form shows. */
export interface HelpTextFields {
  /** Title help */
  title: string;
  /** Robots help */
  robots?: string;
  /** Publish help */
  publishAt?: (string & tags.Format<'date-time'>) | null;
  /** Rating help */
  rating?: number;
  /** Tags help */
  tags?: string[];
}

export const helpTextFields = defineHostSchema<HelpTextFields>({
  validate: typia.createValidate<HelpTextFields>(),
  metadata: typia.json.schema<HelpTextFields>(),
});

export interface StringFormatFields {
  homepage?: string & tags.Format<'url'>;
  website?: string & tags.Format<'uri'>;
  contact?: string & tags.Format<'email'>;
  summary?: string & tags.MaxLength<160>;
  link?: string & tags.Format<'url'> & tags.MaxLength<200>;
  mailbox?: string & tags.Format<'email'> & tags.MaxLength<100>;
  birthday?: string & tags.Format<'date'>;
}

export const stringFormatFields = defineHostSchema<StringFormatFields>({
  validate: typia.createValidate<StringFormatFields>(),
  metadata: typia.json.schema<StringFormatFields>(),
});

/** A testimonial: its first field is long text, so a later field names the entry. */
export interface TestimonialFields {
  quote: string;
  author: string;
  company?: string;
  photoImage?: string;
}

export const testimonialFields = defineHostSchema<TestimonialFields>({
  validate: typia.createValidate<TestimonialFields>(),
  metadata: typia.json.schema<TestimonialFields>(),
});

/** A team member: a short field before `name`, then a list, a group and every kind of column. */
export interface TeamMemberFields {
  role: string;
  name: string;
  links?: { label: string; url: string }[];
  office?: { city: string } | null;
  featured: boolean;
  joined?: string & tags.Format<'date-time'>;
  headshotImage?: string;
  email?: string & tags.Format<'email'>;
}

export const teamMemberFields = defineHostSchema<TeamMemberFields>({
  validate: typia.createValidate<TeamMemberFields>(),
  metadata: typia.json.schema<TeamMemberFields>(),
});

/** Site settings: every field optional, the site's name first, then a long tagline. */
export interface SiteSettingsFields {
  siteName?: string;
  tagline?: string & tags.MaxLength<500>;
  footerNote?: string;
}

export const siteSettingsFields = defineHostSchema<SiteSettingsFields>({
  validate: typia.createValidate<SiteSettingsFields>(),
  metadata: typia.json.schema<SiteSettingsFields>(),
});

/** A banner: a picture field comes first, so a later short field names the entry. */
export interface HeroFields {
  heroImage: string;
  headline: string;
}

export const heroFields = defineHostSchema<HeroFields>({
  validate: typia.createValidate<HeroFields>(),
  metadata: typia.json.schema<HeroFields>(),
});

/** A navigation block: a title, a menu of links and a group of fields, the last two beyond what the form edits. */
export interface NavigationFields {
  title: string;
  menu: { label: string; href: string }[];
  seo: { title: string };
  tags?: ('news' | 'docs')[];
  footer?: string | { href: string }[];
}

export const navigationFields = defineHostSchema<NavigationFields>({
  validate: typia.createValidate<NavigationFields>(),
  metadata: typia.json.schema<NavigationFields>(),
});

/** One field per kind of problem the form explains in plain words. */
export interface FieldRuleFields {
  name: string & tags.MinLength<1>;
  code?: string & tags.MaxLength<5>;
  slug?: string & tags.MinLength<3>;
  contact?: string & tags.Format<'email'>;
  homepage?: string & tags.Format<'url'>;
  website?: string & tags.Format<'uri'>;
  startsAt?: string & tags.Format<'date-time'>;
  birthday?: string & tags.Format<'date'>;
  rating?: number & tags.Minimum<1> & tags.Maximum<5>;
  above?: number & tags.ExclusiveMinimum<0>;
  below?: number & tags.ExclusiveMaximum<10>;
  step?: number & tags.MultipleOf<5>;
  count?: number & tags.Type<'uint32'>;
  kind?: 'number' | 'boolean';
  price?: number | null;
  featured?: boolean;
  audience?: 'dev' | 'ops';
  sku?: string & tags.Pattern<'^[A-Z]+$'>;
  labels?: string[];
  note?: string;
  seo?: { title: string };
}

export const fieldRuleFields = defineHostSchema<FieldRuleFields>({
  validate: typia.createValidate<FieldRuleFields>(),
  metadata: typia.json.schema<FieldRuleFields>(),
});
