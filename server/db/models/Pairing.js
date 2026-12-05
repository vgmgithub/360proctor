import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../sequelize.js';
export class Pairing extends Model {
}
Pairing.init({
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    primarySocketId: { type: DataTypes.STRING(100), allowNull: false },
    secondarySocketId: { type: DataTypes.STRING(100), allowNull: false },
    pairedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
    unpairedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    unpairReason: { type: DataTypes.STRING(50), allowNull: true, defaultValue: null },
    unpairNotes: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
}, { sequelize, tableName: 'pairings' });
