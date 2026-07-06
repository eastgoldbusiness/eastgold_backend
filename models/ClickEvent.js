/**
 * Contact-button click event — one document per tracked click on a Call,
 * WhatsApp or generic Contact button. Stored in the `click_events` collection.
 * The collection doubles as an audit log; the analytics dashboard aggregates it.
 */
import mongoose from 'mongoose'

export const CLICK_TYPES = ['call', 'whatsapp', 'contact']

const clickEventSchema = new mongoose.Schema(
  {
    type: { type: String, enum: CLICK_TYPES, required: true, index: true },
    // Optional request context, captured best-effort.
    ip: { type: String, default: '', trim: true },
    // First-party visitor id from the `eg_vid` cookie, when the browser keeps
    // it (blocked as a third-party cookie in some browsers — see controller).
    visitorId: { type: String, default: '', trim: true },
    userAgent: { type: String, default: '', trim: true },
  },
  { timestamps: true, collection: 'click_events' },
)

// `createdAt` is the click timestamp; index it for the today/total date filters.
clickEventSchema.index({ createdAt: -1 })

// Support the dedupe "has this identity clicked this type recently?" lookups.
clickEventSchema.index({ visitorId: 1, type: 1, createdAt: -1 })
clickEventSchema.index({ ip: 1, type: 1, createdAt: -1 })

export const ClickEvent = mongoose.model('ClickEvent', clickEventSchema)
export default ClickEvent
