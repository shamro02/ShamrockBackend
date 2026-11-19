import { Schema, model, Document, Types } from "mongoose";

/**
 * "This spin report was already recorded" — one per spin-log the server accepted that carried a
 * clientSpinId (the browser's own id for the spin). The browser retries a report that failed (no
 * answer / server error — see frontEnd api/spinLogQueue.ts); a retry of a report the server did get
 * is answered from here instead of recording the spin (and moving the balance) twice. Kept 30 days.
 */
export interface ISpinLogReceipt extends Document {
  clientSpinId: string;
  userId: Types.ObjectId;
  createdAt: Date;
}

const spinLogReceiptSchema = new Schema<ISpinLogReceipt>({
  clientSpinId: { type: String, required: true, unique: true },
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  createdAt: { type: Date, default: () => new Date(), expires: 60 * 60 * 24 * 30 },
});

export const SpinLogReceipt = model<ISpinLogReceipt>("SpinLogReceipt", spinLogReceiptSchema);
