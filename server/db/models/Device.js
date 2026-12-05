import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../sequelize.js';
export class Device extends Model {
}
Device.init({
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    role: { type: DataTypes.ENUM('primary', 'secondary'), allowNull: false },
    socketId: { type: DataTypes.STRING(100), allowNull: false },
    connectedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
    disconnectedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
}, { sequelize, tableName: 'devices' });
