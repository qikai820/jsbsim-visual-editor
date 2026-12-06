import { memo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useFlowStore } from '../store/flowStore';
import type { SubFileType } from '../types';
import { useLanguage } from '../i18n';

export default memo(function FileManager() {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const { subFiles, addSubFile, removeSubFile, setEditingSubFile, editingSubFileId } = useFlowStore(useShallow(state => ({
    subFiles: state.subFiles, addSubFile: state.addSubFile, removeSubFile: state.removeSubFile,
    setEditingSubFile: state.setEditingSubFile, editingSubFileId: state.editingSubFileId,
  })));
  const [addingType, setAddingType] = useState<SubFileType | null>(null);
  const [newFileName, setNewFileName] = useState('');

  const sections: { type: SubFileType; label: string; icon: string }[] = [
    { type: 'engine', label: tr('发动机', 'Engines'), icon: '⚙️' },
    { type: 'thruster', label: tr('推力器', 'Thrusters'), icon: '🔄' },
    { type: 'system', label: tr('系统', 'Systems'), icon: '🔗' },
  ];

  const handleAdd = (type: SubFileType) => {
    if (!newFileName.trim()) return;
    addSubFile(type, newFileName.trim());
    setNewFileName('');
    setAddingType(null);
  };

  return (
    <div className="file-manager">
      <h3>{tr('文件管理', 'Files')}</h3>
      {sections.map(section => {
        const files = subFiles.filter(f => f.fileType === section.type);
        return (
          <div key={section.type} className="fm-section">
            <div className="fm-section-header">
              <span className="fm-section-title">{section.icon} {section.label}</span>
              <button className="fm-add-btn" onClick={() => { setAddingType(section.type); setNewFileName(''); }}>{tr('+ 添加', '+ Add')}</button>
            </div>
            {addingType === section.type && (
              <div className="fm-add-row">
                <input
                  className="fm-add-input"
                  value={newFileName}
                  onChange={e => setNewFileName(e.target.value)}
                  placeholder={tr('文件名，例如 engIO360', 'File name, e.g. engIO360')}
                  onKeyDown={e => e.key === 'Enter' && handleAdd(section.type)}
                  autoFocus
                />
                <button onClick={() => handleAdd(section.type)}>✓</button>
                <button onClick={() => setAddingType(null)}>✗</button>
              </div>
            )}
            {files.map(file => (
              <div
                key={file.id}
                className={`fm-file-item ${editingSubFileId === file.id ? 'active' : ''}`}
                onClick={() => setEditingSubFile(file.id)}
              >
                <span className="fm-file-name">{file.fileName}</span>
                <div className="fm-actions">
                  <button className="fm-edit-btn" aria-label={tr('编辑文件', 'Edit File')} onClick={e => { e.stopPropagation(); setEditingSubFile(file.id); }}>✏️</button>
                  <button className="fm-delete-btn" aria-label={tr('删除文件', 'Delete File')} onClick={e => { e.stopPropagation(); removeSubFile(file.id); }}>🗑️</button>
                </div>
              </div>
            ))}
            {files.length === 0 && <div className="fm-empty">{tr('暂无文件', 'No files')}</div>}
          </div>
        );
      })}
    </div>
  );
});
