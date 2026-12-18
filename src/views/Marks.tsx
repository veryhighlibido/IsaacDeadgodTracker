import { useState } from 'react';
import { MARK_BOSSES, MARK_LAYERS, type MarkLayer } from '../core/domain';
import { sprite } from '../data';
import { useLang } from '../i18n';
import { MARK_IMAGE, markLevelWord, markSprite } from '../labels';
import { characterName, type Derived } from '../model';
import { Sprite } from '../sprite';
import { Seg, Sheet } from '../ui';

export function Marks({ derived, online }: { derived: Derived; online: boolean }) {
  const { s } = useLang();
  const [picked, setPicked] = useState<MarkLayer>('offline');
  const layer = online ? picked : 'offline';
  const hard = layer === 'online' ? derived.onlineMarksHard : derived.marksHard;
  const any = layer === 'online' ? derived.onlineMarksAny : derived.marksAny;
  const total = derived.marks.length * MARK_BOSSES.length;

  return (
    <>
      {online && (
        <div className="toolbar">
          <Seg value={layer} options={MARK_LAYERS} label={(key) => s.markLayers[key]} onChange={setPicked} />
        </div>
      )}
      <Sheet title={s.marks} note={s.marksNote(hard.done, any.done, total)}>
        <div style={{ overflowX: 'auto' }}>
          <table className="matrix">
            <colgroup>
              <col className="head" />
              {MARK_BOSSES.map((boss) => (
                <col key={boss} className="boss" />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className="head-label">{s.character}</th>
                {MARK_BOSSES.map((boss) => (
                  <th key={boss} title={MARK_IMAGE[boss]}>
                    <Sprite src={sprite.mark(MARK_IMAGE[boss], markSprite(layer, 2))} alt={MARK_IMAGE[boss]} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {derived.marks.map((row, characterId) => (
                <tr key={characterId}>
                  <th className="row-head">
                    <Sprite src={sprite.character(characterName(characterId))} alt="" />
                    {characterName(characterId)}
                  </th>
                  {row.map((cell) => {
                    const level = cell[layer];
                    return (
                      <td key={cell.boss} data-level={level}>
                        {level > 0 ? (
                          <Sprite
                            src={sprite.mark(MARK_IMAGE[cell.boss], markSprite(layer, level))}
                            alt={markLevelWord(cell.boss, level === 2 ? 2 : 1, s)}
                            title={`${characterName(characterId)} · ${MARK_IMAGE[cell.boss]} · ${markLevelWord(cell.boss, level === 2 ? 2 : 1, s)}`}
                          />
                        ) : (
                          <span className="void" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Sheet>
    </>
  );
}
