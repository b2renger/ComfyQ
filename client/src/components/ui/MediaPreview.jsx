import React from 'react';
import { Music } from 'lucide-react';
import { isVideo, isModel3d, isSplat, isAudio, getImageUrl } from '../../utils/api';
import FilmPreview from './FilmPreview';
import LiveModel from './LiveModel';
import Whole from './Whole';

// One file as a thumbnail (My Generations, the dashboard): whole, on the calm ground of its
// box, whatever its shape (owner, 2027-01-02: posters and screens lost their edges). A
// whole job, in a card, is ResultTile's.
const MediaPreview = ({ filename }) => {
    const url = getImageUrl(filename);
    // No player fits here: the thumbnail opens the sound.
    if (isAudio(filename)) return <span className="w-full h-full flex items-center justify-center text-muted"><Music size={18} /></span>;
    if (isModel3d(filename) || isSplat(filename)) return <LiveModel url={url} />;
    if (isVideo(filename)) return <FilmPreview url={url} alone small />;
    return <Whole file={filename} alt="Preview" />;
};

export default MediaPreview;
