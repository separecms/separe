// Core field types, registered in catalogue order (GET /v1/field-types and get_schema format "field-types" list them so). 0.17: Sanity's
// types (string, text, number, boolean, date, datetime, url, email, slug, reference, array, object, image, file, block,
// geopoint) plus value types Sanity has no primitive for (range, color, time, link, embed, user, message, json).
// 0.30 (TES-351): article blocks gallery, code and table (fields and Portable Text blocks).
import { registerFieldType, getFieldType } from '../registry.ts'
import { stringType, textType, urlType, emailType } from './text.ts'
import { numberType, rangeType, booleanType } from './number.ts'
import { dateType, datetimeType, timeType } from './date.ts'
import { slugType, colorType, jsonType } from './slug.ts'
import { geopointType } from './geopoint.ts'
import { countryType } from './country.ts' // TES-445
import { referenceType, userType } from './reference.ts'
import { bylineType } from './byline.ts' // TES-569
import { linkType } from './link.ts'
import { imageType, fileType, embedType } from './media.ts'
import { videoType } from './video.ts' // TES-386
import { audioType } from './audio.ts' // audio-field
import { blockType, messageType } from './richtext.ts'
import { mentionType, inverseType } from './mention.ts' // TES-482
import { rollupType, formulaType } from './computed.ts' // TES-482 (N2)
import { galleryType, codeType, tableType } from './article.ts'
import { databaseViewType } from './database-view.ts' // TES-522 (0.77): linked views in rich text
import { syncedBlockType } from './synced-block.ts' // TES-482 (N4): synced blocks in rich text
import { dividerType, calloutType, toggleType, tableOfContentsType } from './notion-blocks.ts' // TES-722: Notion's basic blocks
import { columnsType, equationType, buttonType, breadcrumbType } from './notion-layout.ts' // TES-723: columns, equations, buttons, breadcrumbs
import { arrayType, objectType } from './structure.ts'

export const CORE_FIELD_TYPES = [
  stringType, textType, numberType, rangeType, emailType, urlType, slugType, colorType, booleanType,
  imageType, fileType, embedType, videoType, audioType, galleryType, codeType, tableType, dividerType, calloutType, toggleType, tableOfContentsType, columnsType, equationType, buttonType, breadcrumbType, databaseViewType, syncedBlockType, blockType,
  referenceType, bylineType, linkType, userType, mentionType, inverseType, rollupType, formulaType,
  dateType, datetimeType, timeType,
  geopointType, countryType,
  objectType, messageType,
  arrayType, jsonType,
]

for (const t of CORE_FIELD_TYPES) if (!getFieldType(t.name)) registerFieldType(t)
