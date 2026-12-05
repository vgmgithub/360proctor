import { DataTypes, Model, type Optional } from 'sequelize';
import { sequelize } from '../sequelize.js';

interface PairingAttributes {
  id: number;
  sessionId: string;
  primarySocketId: string;
  secondarySocketId: string;
  pairedAt: Date;
  unpairedAt: Date | null;
  unpairReason: string | null;
  unpairNotes: string | null;
}

type PairingCreationAttributes = Optional<
  PairingAttributes,
  'id' | 'pairedAt' | 'unpairedAt' | 'unpairReason' | 'unpairNotes'
>;

export class Pairing extends Model<PairingAttributes, PairingCreationAttributes> {
  declare id: number;
  declare sessionId: string;
  declare primarySocketId: string;
  declare secondarySocketId: string;
  declare pairedAt: Date;
  declare unpairedAt: Date | null;
  declare unpairReason: string | null;
  declare unpairNotes: string | null;
}

Pairing.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    primarySocketId: { type: DataTypes.STRING(100), allowNull: false },
    secondarySocketId: { type: DataTypes.STRING(100), allowNull: false },
    pairedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
    unpairedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    unpairReason: { type: DataTypes.STRING(50), allowNull: true, defaultValue: null },
    unpairNotes: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
  },
  { sequelize, tableName: 'pairings' }
);
