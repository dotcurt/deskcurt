import { contextBridge } from 'electron'

contextBridge.exposeInMainWorld('deskcurt', { version: '0.1.0' })
